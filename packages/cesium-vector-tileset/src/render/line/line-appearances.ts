import type { Material } from 'cesium';
import { Ellipsoid, PolylineColorAppearance, PolylineMaterialAppearance } from 'cesium';
import { FILL_TRANSLATION_SHADER } from '../geometry/fill-geometry-primitive';
import { TERRAIN_FRAGMENT, TERRAIN_VERTEX } from '../scene/terrain-atlas';
import { LINE_TILE_CLIP_FRAGMENT, SURFACE_TILE_CLIP_FRAGMENT } from './line-tile-clip';
import { LINE_FAN_PARAMETER_SHADER } from './line-vertex-format';

/**
 * Ground strips retain Native's positions and near-plane clipping, while
 * extruding their joins and caps in Web Mercator before camera projection.
 * The ECEF track uses the WGS84 ground Jacobian; planar tracks use the scene's
 * actual map projection. Both follow MapLibre's perspective width semantics:
 *
 * - a one-device-pixel antialiasing ramp, with a transparent geometry margin
 *   that keeps MSAA sample coverage from attenuating the ramp a second time;
 * - round caps: MapLibre's quad and fragment-distance clipping; round joins
 *   retain fan vertices expanded along the ground segment normals;
 * - dashed lines sample the SDF dash atlas in the fragment shader with the
 *   from/to row crossfade (u_mix), dash lengths in line-width units and a
 *   screen-space SDF edge blur - the MapLibre line_sdf pipeline.
 *
 * Near-plane clipping follows Cesium's PolylineColorAppearanceVS (Apache-2.0).
 * Only the current endpoint needs a clipped position. Adjacent segments
 * supply ground directions even when their far endpoints are clipped.
 */

/**
 * Build the line strip vertex shader. The dash variant declares the dash
 * row attributes; the solid variant does not, so the two appearances only
 * ever require attributes their geometry actually carries (Cesium's
 * validateShaderMatching checks the compiled shader's active attributes
 * against the combined geometry's).
 */
function lineStripShader(kind: 'solid' | 'dash' | 'pattern', batch = false): string {
  const dash = kind === 'dash';
  const textured = dash || kind === 'pattern';
  return `
${TERRAIN_VERTEX}

in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 prevOffset3D;
in vec3 nextOffset3D;
in vec3 position2DHigh;
in vec3 position2DLow;
in vec3 prevOffset2D;
in vec3 nextOffset2D;
in float a_lineFlags;
uniform float u_cvtExtent;
uniform float u_line_width;
uniform vec3 u_line_shape;
uniform vec4 u_line_color;
uniform float u_line_meters_per_pixel;
uniform float u_line_mercator_projection;
${LINE_FAN_PARAMETER_SHADER}
${textured ? 'in float a_linesofar;' : ''}
${kind === 'pattern'
  ? 'uniform float u_line_pattern_scale;'
  : ''}
${dash ? 'in vec3 a_dashFrom;\nin vec3 a_dashTo;' : ''}
${batch
  ? `in vec2 a_tileMiter;
flat out int v_tile;`
  : `in vec4 color;
in float batchId;`}

out vec4 v_color;
out vec2 v_lineDistance;
out float v_gamma_scale;
out float v_width;
out vec2 v_width2;
out float v_blur;
flat out vec3 v_capTangent;
flat out vec3 v_capDenominator;
flat out vec2 v_capExtent;
#ifdef LINE_TILE_CLIP
out vec3 v_lineClip3DEye;
out vec3 v_lineClip2DEye;
#endif
${textured ? 'out float v_linesofar;' : ''}
${dash ? 'out vec3 v_dashFrom;\nout vec3 v_dashTo;' : ''}

void main()
{
    ${batch ? 'v_tile = int(a_tileMiter.x);' : ''}
    uint flags = uint(a_lineFlags);
    uint role = flags >> 3;
    float a_corner = role >= 7u && role < 30u ? 3.0 : float(role);
    float expandDir = float(flags & 3u) - 1.0;
    bool usePrev = (flags & 4u) != 0u;
    float a_cornerParam = role >= 7u && role < 30u ? lineFanParameters[int(role) - 7]
        : (a_corner == 0.0 || role >= 30u ? ${batch ? 'a_tileMiter.y' : 'czm_batchTable_lineMiterLimit(batchId)'} : (usePrev ? 1.0 : -1.0));
    ${batch
      ? `float width = u_line_width;
    vec3 shape = u_line_shape;`
      : `vec4 instancePaint = czm_batchTable_lineWidth(batchId);
    float width = instancePaint.x * u_line_width;
    vec3 shape = instancePaint.yzw * u_line_width + u_line_shape;`}
    float gap = shape.x * 0.5;
    float paintRadius = gap + width * (gap > 0.0 ? 1.0 : 0.5);
    v_width2 = vec2(paintRadius + (width > 0.0 ? 0.5 / czm_pixelRatio : 0.0),
        gap + (gap > 0.0 ? 0.5 / czm_pixelRatio : 0.0));
    v_blur = shape.z;
    // MapLibre extrudes in the ground plane before projection. The extra
    // transparent device pixel retains Native's multisample geometry margin.
    float outset = paintRadius + 1.5 / czm_pixelRatio;

    v_color = ${batch ? '' : 'color * '}u_line_color;
    v_color.a *= step(0.001, width);
    v_width = width;
${dash ? '    v_linesofar = a_linesofar;' : ''}
${kind === 'pattern'
  ? '    v_linesofar = a_linesofar * u_line_pattern_scale / max(width, czm_epsilon7);'
  : ''}
${dash ? '    v_dashFrom = a_dashFrom;\n    v_dashTo = a_dashTo;\n' : ''}

    vec4 position3DEC = vec4(0.0, 0.0, 0.0, 1.0);
    vec4 prev3DEC = position3DEC;
    vec4 next3DEC = position3DEC;
    vec3 east3DEC = vec3(0.0);
    vec3 north3DEC = vec3(0.0);
    vec2 previousGround3D = vec2(0.0);
    vec2 nextGround3D = vec2(0.0);
    if (czm_morphTime > 0.0)
    {
        vec4 p3D = czm_translateRelativeToEye(position3DHigh * 65536.0, position3DLow);
        vec3 centerMC = position3DHigh * 65536.0 + position3DLow;
        vec4 prev = p3D + vec4(prevOffset3D, 0.0);
        vec4 next = p3D + vec4(nextOffset3D, 0.0);
        if (u_cvtNodes > 0)
            p3D.xyz += cvt_terrainOffset(centerMC);
        position3DEC = czm_modelViewRelativeToEye * p3D;
        if (u_cvtNodes > 0)
        {
            // Joins use the original Mercator tangents. Neighbour heights
            // affect only near clipping and the 0.1 m coincident-point test.
            // Bound the near-parallel tolerance by the longest possible
            // lifted segment. Offset joins can move across the plane.
            float previousLength = length(prevOffset3D);
            float nextLength = length(nextOffset3D);
            float tolerance = czm_epsilon7 * (max(previousLength, nextLength) + 2.0 * u_cvtExtent);
            float positionError = 8.0 * czm_epsilon7 * length(p3D.xyz);
            if (shape.y != 0.0 || position3DEC.z >= -czm_currentFrustum.x - tolerance
                || min(previousLength, nextLength) <= 4.0 * czm_epsilon1 + positionError
                || u_cvtExtent >= 0.5 * length(centerMC))
            {
                prev.xyz += cvt_terrainOffset(centerMC + prevOffset3D);
                next.xyz += cvt_terrainOffset(centerMC + nextOffset3D);
            }
            else
            {
                prev.xyz = p3D.xyz + prevOffset3D;
                next.xyz = p3D.xyz + nextOffset3D;
            }
        }
        prev3DEC = czm_modelViewRelativeToEye * prev;
        next3DEC = czm_modelViewRelativeToEye * next;
        // Differential of WGS84 ECEF with respect to Web Mercator x/y.
        // Keeping the two axes separate preserves pitch and bearing shear;
        // a camera-distance scalar cannot represent this transformation.
        vec3 world = (czm_model * vec4(centerMC, 1.0)).xyz;
        vec3 normal = czm_geodeticSurfaceNormal(world, vec3(0.0),
            vec3(${Ellipsoid.WGS84.oneOverRadiiSquared.x}, ${Ellipsoid.WGS84.oneOverRadiiSquared.y}, ${Ellipsoid.WGS84.oneOverRadiiSquared.z}));
        vec3 east = normalize(vec3(-normal.y, normal.x, 0.0));
        vec3 north = cross(normal, east);
        float cosine = length(normal.xy);
        float eccentricitySquared = ${1 - (Ellipsoid.WGS84.minimumRadius / Ellipsoid.WGS84.maximumRadius) ** 2};
        float denominator = 1.0 - eccentricitySquared * normal.z * normal.z;
        float primeVertical = ${Ellipsoid.WGS84.maximumRadius.toFixed(1)} / sqrt(denominator);
        float meridional = primeVertical * (1.0 - eccentricitySquared) / denominator;
        vec3 radiiSquared = vec3(${Ellipsoid.WGS84.radiiSquared.x.toFixed(1)}, ${Ellipsoid.WGS84.radiiSquared.y.toFixed(1)}, ${Ellipsoid.WGS84.radiiSquared.z.toFixed(1)});
        vec3 surface = radiiSquared * normal / sqrt(dot(radiiSquared * normal, normal));
        float height = dot(world - surface, normal);
        vec2 scale = vec2(primeVertical + height, meridional + height) * cosine / ${Ellipsoid.WGS84.maximumRadius.toFixed(1)};
        east3DEC = czm_viewRotation * east * scale.x;
        north3DEC = czm_viewRotation * north * scale.y;
        vec3 previousWorld = mat3(czm_model) * prevOffset3D;
        vec3 nextWorld = mat3(czm_model) * nextOffset3D;
        previousGround3D = vec2(dot(previousWorld, east), dot(previousWorld, north)) / scale;
        nextGround3D = vec2(dot(nextWorld, east), dot(nextWorld, north)) / scale;
    }
    vec4 position2DEC = vec4(0.0, 0.0, 0.0, 1.0);
    vec4 prev2DEC = position2DEC;
    vec4 next2DEC = position2DEC;
    vec3 east2DEC = vec3(0.0);
    vec3 north2DEC = vec3(0.0);
    vec2 previousGround2D = vec2(0.0);
    vec2 nextGround2D = vec2(0.0);
    if (czm_morphTime < 1.0)
    {
        vec4 p2D = czm_translateRelativeToEye(position2DHigh.zxy * 65536.0, position2DLow.zxy);
        position2DEC = czm_modelViewRelativeToEye * p2D;
        prev2DEC = czm_modelViewRelativeToEye * (p2D + vec4(prevOffset2D.zxy, 0.0));
        next2DEC = czm_modelViewRelativeToEye * (p2D + vec4(nextOffset2D.zxy, 0.0));
        // GeographicProjection uses R*latitude, while WebMercatorProjection
        // uses R*log(tan(pi/4+latitude/2)). Native records retain either one.
        float planarNorthScale = u_line_mercator_projection > 0.5 ? 1.0
            : cos((position2DHigh.y * 65536.0 + position2DLow.y) / ${Ellipsoid.WGS84.maximumRadius.toFixed(1)});
        east2DEC = (czm_modelViewRelativeToEye * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
        north2DEC = (czm_modelViewRelativeToEye * vec4(0.0, 0.0, planarNorthScale, 0.0)).xyz;
        previousGround2D = prevOffset2D.xy / vec2(1.0, planarNorthScale);
        nextGround2D = nextOffset2D.xy / vec2(1.0, planarNorthScale);
    }
    vec4 positionEC = czm_columbusViewMorph(position2DEC, position3DEC, czm_morphTime);
    vec4 prevEC = czm_columbusViewMorph(prev2DEC, prev3DEC, czm_morphTime);
    vec4 nextEC = czm_columbusViewMorph(next2DEC, next3DEC, czm_morphTime);
    vec3 eastEC = mix(east2DEC, east3DEC, czm_morphTime);
    vec3 northEC = mix(north2DEC, north3DEC, czm_morphTime);
    vec2 previousGround = mix(previousGround2D, previousGround3D, czm_morphTime);
    vec2 nextGround = mix(nextGround2D, nextGround3D, czm_morphTime);

    // Offset translates the entire join/cap, rather than each fan radius.
    // Apply it before near-plane clipping, in both Native position tracks.
    if (shape.y != 0.0)
    {
        vec2 before = length(previousGround) > czm_epsilon7 ? normalize(previousGround) : -normalize(nextGround);
        vec2 after = length(nextGround) > czm_epsilon7 ? normalize(nextGround) : -before;
        vec2 beforeNormal = vec2(-before.y, before.x);
        vec2 afterNormal = vec2(after.y, -after.x);
        vec2 normalSum = beforeNormal + afterNormal;
        vec2 joinNormal = length(normalSum) > czm_epsilon6 ? normalize(normalSum) : afterNormal;
        float miter = 1.0 / max(abs(dot(joinNormal, afterNormal)), czm_epsilon6);
        vec2 offsetNormal = joinNormal * min(miter, 2.0);
        float fallback = clamp((miter - 3.0) / 5.0, 0.0, 1.0);
        offsetNormal = mix(offsetNormal, usePrev ? beforeNormal : afterNormal, fallback);
        vec2 offset = offsetNormal * shape.y * u_line_meters_per_pixel;
        vec3 offset3DEC = east3DEC * offset.x + north3DEC * offset.y;
        vec3 offset2DEC = east2DEC * offset.x + north2DEC * offset.y;
        position3DEC.xyz += offset3DEC;
        prev3DEC.xyz += offset3DEC;
        next3DEC.xyz += offset3DEC;
        position2DEC.xyz += offset2DEC;
        prev2DEC.xyz += offset2DEC;
        next2DEC.xyz += offset2DEC;
        vec3 offsetEC = mix(offset2DEC, offset3DEC, czm_morphTime);
        positionEC.xyz += offsetEC;
        prevEC.xyz += offsetEC;
        nextEC.xyz += offsetEC;
    }

    // Eye space looks down -Z. Keep the common visible case free of
    // ray normalization and reuse the same fraction in both morph tracks.
    float nearZ = -czm_currentFrustum.x;
    vec4 clippedPositionEC = positionEC;
    float clipFraction = 0.0;
    bool prevSegmentCulled = false;
    bool nextSegmentCulled = false;
    if (positionEC.z > nearZ)
    {
        prevSegmentCulled = prevEC.z > nearZ;
        nextSegmentCulled = nextEC.z > nearZ;
        vec3 segment = (usePrev ? prevEC.xyz : nextEC.xyz) - positionEC.xyz;
        if ((usePrev ? prevSegmentCulled : nextSegmentCulled)
            || -segment.z < czm_epsilon7 * length(segment))
        {
            gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
            return;
        }
        clipFraction = (nearZ - positionEC.z) / segment.z;
        clippedPositionEC.xy += clipFraction * segment.xy;
        clippedPositionEC.z = nearZ;
    }
    else
    {
        // Match Native's near-parallel tolerance for an adjacent endpoint
        // behind the plane. A crossing with a usable slope keeps its join.
        prevSegmentCulled = prevEC.z > nearZ
            && prevEC.z - positionEC.z < czm_epsilon7 * length(prevEC.xyz - positionEC.xyz);
        nextSegmentCulled = nextEC.z > nearZ
            && nextEC.z - positionEC.z < czm_epsilon7 * length(nextEC.xyz - positionEC.xyz);
    }

    vec2 directionToPrevGround = normalize(previousGround);
    vec2 directionToNextGround = normalize(nextGround);
    if (prevSegmentCulled)
    {
        directionToPrevGround = -directionToNextGround;
    }
    else if (nextSegmentCulled)
    {
        directionToNextGround = -directionToPrevGround;
    }

    // Ground normals use east/north axes, before the perspective transform.
    vec2 nPrev = vec2(-directionToPrevGround.y, directionToPrevGround.x);
    vec2 nNext = vec2(directionToNextGround.y, -directionToNextGround.x);

    vec2 thisSegmentForwardGround, otherSegmentForwardGround;
    if (usePrev)
    {
        thisSegmentForwardGround = -directionToPrevGround;
        otherSegmentForwardGround = directionToNextGround;
    }
    else
    {
        thisSegmentForwardGround = directionToNextGround;
        otherSegmentForwardGround = -directionToPrevGround;
    }

    vec2 offsetDir = vec2(0.0);
    vec2 squareTangent = vec2(0.0);
    float expandWidth = outset;

    if (a_corner == 1.0 || a_corner == 2.0)
    {
        // Butt vertex: half width along one segment's own normal, no miter.
        vec2 n = a_corner == 1.0 ? nPrev : nNext;
        offsetDir = n * expandDir;
    }
    else if (a_corner == 3.0)
    {
        // Round join fan: sweep the ground normals before projection.
        float crossN = nPrev.x * nNext.y - nPrev.y * nNext.x;
        float phi = atan(crossN, dot(nPrev, nNext));
        float theta = phi * a_cornerParam;
        float c = cos(theta);
        float s = sin(theta);
        offsetDir = expandDir * vec2(nPrev.x * c - nPrev.y * s, nPrev.x * s + nPrev.y * c);
    }
    else if (a_corner == 4.0 || a_corner == 5.0)
    {
        // Both caps extend a quad by half a width. Round caps use the endpoint
        // pair's flat coordinates for fragment-space semicircle clipping.
        vec2 left = usePrev ? nPrev : nNext;
        vec2 fwd = usePrev ? -directionToPrevGround : directionToNextGround;
        // Square caps have no fragment clipping along the tangent, so their
        // painted length must exclude the transparent MSAA geometry margin.
        float capScale = a_corner == 5.0 ? (outset - 1.0 / czm_pixelRatio) / outset : 1.0;
        offsetDir = left * expandDir + fwd * a_cornerParam * capScale;
        if (a_corner == 5.0)
            squareTangent = fwd * a_cornerParam;
    }
    else if (a_corner == 6.0)
    {
        // Centerline anchor of the round-join fan wedges.
        offsetDir = vec2(0.0);
    }
    else
    {
        // Regular vertex: bounded miter expansion in the ground plane.
        vec2 thisSegmentNormal = vec2(thisSegmentForwardGround.y, -thisSegmentForwardGround.x);
        vec2 groundNormal = thisSegmentNormal;
        if (!czm_equalsEpsilon(prevEC.xyz - positionEC.xyz, vec3(0.0), czm_epsilon1) && !czm_equalsEpsilon(nextEC.xyz - positionEC.xyz, vec3(0.0), czm_epsilon1))
        {
            vec2 otherSegmentNormal = vec2(otherSegmentForwardGround.y, -otherSegmentForwardGround.x);

            vec2 normalSum = thisSegmentNormal + otherSegmentNormal;
            float normalSumLength = length(normalSum);
            groundNormal = normalSumLength < czm_epsilon6 ? thisSegmentNormal : (normalSum / normalSumLength);

            vec2 u = -thisSegmentForwardGround;
            vec2 v = groundNormal;
            float sinAngle = abs(u.x * v.y - u.y * v.x);
            // Regular vertices read the feature's exact FLOAT miter limit
            // from Native's instance table.
            expandWidth = clamp(expandWidth / sinAngle, 0.0, outset * max(a_cornerParam, 1.0));
        }
        offsetDir = groundNormal * expandDir;
    }

    // MapLibre's gamma is measured from its painted AA envelope, rather than
    // our additional transparent multisample margin. unitsToPixels uses CSS
    // pixels, so DPR enters only the AA distance and the device viewport.
    vec2 direction = offsetDir * expandWidth / outset + squareTangent / (outset * czm_pixelRatio);
    vec2 gammaDirection = length(direction) > 0.0 ? direction : nNext;
    vec2 paintExtrusion = gammaDirection * (paintRadius + 0.5 / czm_pixelRatio);
    vec3 paintExpansionEC = (eastEC * paintExtrusion.x + northEC * paintExtrusion.y) * u_line_meters_per_pixel;
    vec4 projectedCenter = czm_projection * clippedPositionEC;
    v_capTangent = vec3(0.0);
    v_capDenominator = vec3(0.0, 0.0, 1.0);
    v_capExtent = vec2(0.0);
    if (role >= 30u || a_corner == 4.0)
    {
        // The endpoint pair provokes the cap and its adjacent strip. Both
        // triangles must evaluate the same ground semicircle at a pixel
        // centre, including MSAA pixels straddling their shared edge.
        // Invert the ground-plane homography instead of using a screen-space
        // circle: perspective may shear and foreshorten the two ground axes.
        vec4 projectedEast = czm_projection * vec4(eastEC * u_line_meters_per_pixel, 0.0);
        vec4 projectedNorth = czm_projection * vec4(northEC * u_line_meters_per_pixel, 0.0);
        mat3 groundFromClip = inverse(mat3(
            vec3(projectedEast.xy, projectedEast.w),
            vec3(projectedNorth.xy, projectedNorth.w),
            vec3(projectedCenter.xy, projectedCenter.w)));
        vec2 outward = -(usePrev ? directionToPrevGround : directionToNextGround);
        v_capTangent = outward.x * vec3(groundFromClip[0].x, groundFromClip[1].x, groundFromClip[2].x)
            + outward.y * vec3(groundFromClip[0].y, groundFromClip[1].y, groundFromClip[2].y);
        v_capDenominator = vec3(groundFromClip[0].z, groundFromClip[1].z, groundFromClip[2].z);
        v_capExtent = vec2(1.0, role == 31u
            ? length(usePrev ? previousGround : nextGround) / u_line_meters_per_pixel : -1.0);
    }
    vec4 projectedPaint = czm_projection * (clippedPositionEC + vec4(paintExpansionEC, 0.0));
    vec2 screenExtrusion = (projectedPaint.xy - projectedCenter.xy) / projectedPaint.w
        * czm_viewport.zw / (2.0 * czm_pixelRatio);
    v_gamma_scale = length(paintExtrusion) / max(length(screenExtrusion), czm_epsilon7);
    // One transparent device pixel must remain one projected device pixel,
    // even when perspective makes a ground pixel substantially narrower.
    float geometryOutset = paintRadius + (0.5 + v_gamma_scale) / czm_pixelRatio;
    vec2 extrusion = direction * geometryOutset - squareTangent * v_gamma_scale / czm_pixelRatio;
    vec3 expansionEC = (eastEC * extrusion.x + northEC * extrusion.y) * u_line_meters_per_pixel;
    vec4 expandedPositionEC = clippedPositionEC + vec4(expansionEC, 0.0);
    gl_Position = czm_projection * expandedPositionEC;
    v_lineDistance = vec2(expandDir, a_corner == 4.0 ? abs(a_cornerParam) : 0.0) * geometryOutset;
#ifdef LINE_TILE_CLIP
    // Native's inverseProjection is zero in 2D/orthographic views. Its
    // window helper also restores those views from the current frustum.
    vec3 pixelEC = expandedPositionEC.xyz;
    vec3 clipped3DEC = position3DEC.xyz + clipFraction * ((usePrev ? prev3DEC : next3DEC).xyz - position3DEC.xyz);
    vec3 clipped2DEC = position2DEC.xyz + clipFraction * ((usePrev ? prev2DEC : next2DEC).xyz - position2DEC.xyz);
    v_lineClip3DEye = czm_morphTime == 1.0 ? pixelEC : clipped3DEC + expansionEC;
    v_lineClip2DEye = czm_morphTime == 0.0 ? pixelEC : clipped2DEC + expansionEC;
#endif
    // Perspective interpolation retains ground distances for both coverage
    // and dash atlas coordinates, as in MapLibre's v_normal/v_linesofar.
}
`;
}

const LINE_STRIP_VS = lineStripShader('dash');
const LINE_AA_VS = lineStripShader('solid');

const LINE_COVERAGE_SHADER = `
${TERRAIN_FRAGMENT}
${LINE_TILE_CLIP_FRAGMENT}
float lineCoverage()
{
#ifdef LINE_TILE_CLIP
    clipLineTile();
#endif
    cvt_surfaceDepth();
    float tangent = max(v_lineDistance.y, 0.0);
    if (v_capExtent.x > 0.0)
    {
        vec3 clip = vec3((gl_FragCoord.xy - czm_viewport.xy) / czm_viewport.zw * 2.0 - 1.0, 1.0);
        float along = dot(v_capTangent, clip) / dot(v_capDenominator, clip);
        tangent = max(along, 0.0);
        if (v_capExtent.y >= 0.0)
            tangent = max(tangent, -along - v_capExtent.y);
    }
    float distance = length(vec2(v_lineDistance.x, tangent));
    float blur = (v_blur + 1.0 / czm_pixelRatio) * v_gamma_scale;
    return clamp(min(distance - (v_width2.y - blur), v_width2.x - distance) / blur, 0.0, 1.0);
}
`;

const LINE_AA_FS = `
in vec4 v_color;
in vec2 v_lineDistance;
in float v_gamma_scale;
in float v_width;
in vec2 v_width2;
in float v_blur;
flat in vec3 v_capTangent;
flat in vec3 v_capDenominator;
flat in vec2 v_capExtent;

${LINE_COVERAGE_SHADER}

void main()
{
    float coverage = lineCoverage();
    out_FragColor = vec4(v_color.rgb, v_color.a * coverage);
}
`;

const DASH_LINE_FS = `
${LINE_COVERAGE_SHADER}

void main()
{
    float coverage = lineCoverage();
    if (coverage == 0.0)
    {
        out_FragColor = vec4(0.0);
        return;
    }
    czm_materialInput materialInput;
    materialInput.positionToEyeEC = vec3(0.0, 0.0, 0.0);
    materialInput.normalEC = vec3(0.0, 0.0, 1.0);
    materialInput.st = vec2(0.0);
    czm_material material = czm_getMaterial(materialInput);
    out_FragColor = vec4(v_color.rgb, v_color.a * coverage * material.alpha);
}
`;

// A batch owns only the color draw. Native retains the per-instance tables
// and the unmerged geometry for picking, including independent drill picks.
export const LINE_BATCH_SIZE = 8;
export function lineBatchShaders(dash?: Material) {
  return {
    vertexShaderSource: lineTileShader(lineStripShader(dash ? 'dash' : 'solid', true)).replaceAll('czm_morphTime', '1.0'),
    fragmentShaderSource: `#define LINE_BATCH_SIZE ${LINE_BATCH_SIZE}\n${lineTileShader(dash
      ? `${dash.shaderSource}\n${DASH_LINE_FS}`
      : LINE_AA_FS).replaceAll('czm_morphTime', '1.0')}`,
  };
}

/**
 * PolylineColorAppearance with the antialiasing ramp from {@link LINE_AA_FS}
 * and the round cap/join geometry from {@link LINE_STRIP_VS}. The vertex
 * shader retains Native's instance colors and picking while projecting the
 * ground extrusion and its antialiasing envelope.
 *
 * The appearance enables alpha blending for edge coverage, including opaque
 * paint. The ground command plan retains that blend state while placing the
 * commands in the OPAQUE execution slot to preserve style order.
 */
export class LineAAAppearance extends PolylineColorAppearance {
  constructor() {
    super({
      translucent: true,
      vertexShaderSource: lineTileShader(LINE_AA_VS),
      fragmentShaderSource: lineTileShader(LINE_AA_FS),
      // Round cap/join fans mix windings with the strip; render double-sided.
      renderState: {
        cull: { enabled: false },
      },
    });
  }
}

/** MapLibre fill outlines are one-pixel line segments over the fill mesh. */
export class FillOutlineAppearance extends PolylineColorAppearance {
  constructor() {
    super({
      translucent: true,
      vertexShaderSource: `
${TERRAIN_VERTEX}
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 color;
in float batchId;
out vec4 v_color;
out vec2 v_position;
out vec3 v_centerEye;
${FILL_TRANSLATION_SHADER}
void main()
{
    vec4 position = czm_computePosition();
    position.xyz += cvt_terrainOffset(position3DHigh + position3DLow);
    if (any(notEqual(u_fillTranslate, vec2(0.0)))) {
        vec3 normal = vec3(1.0, 0.0, 0.0);
        if (czm_morphTime > 0.0 || !u_fillMercator)
            normal = normalize((position3DHigh + position3DLow) / (czm_ellipsoidRadii * czm_ellipsoidRadii));
        position = cvt_translateFillPosition(position, normal);
    }
    vec4 positionEC = czm_modelViewRelativeToEye * position;
    gl_Position = czm_projection * positionEC;
    v_position = (gl_Position.xy / gl_Position.w * 0.5 + 0.5) * czm_viewport.zw + czm_viewport.xy;
    v_centerEye = positionEC.xyz;
    v_color = color;
}
`,
      fragmentShaderSource: `
in vec4 v_color;
in vec2 v_position;
${TERRAIN_FRAGMENT}
${SURFACE_TILE_CLIP_FRAGMENT}
void main()
{
    clipSurfaceTile();
    cvt_surfaceDepth();
    float coverage = 1.0 - smoothstep(0.0, 1.0, length(v_position - gl_FragCoord.xy));
    out_FragColor = vec4(v_color.rgb, v_color.a * coverage);
}
`,
      renderState: {
        cull: { enabled: false },
      },
    });
  }
}

/**
 * PolylineMaterialAppearance with the dash SDF fragment shader: the line
 * antialiasing ramp plus the dash coverage from the material (see
 * the line atlas material), colored per instance like the solid
 * track. The dash row data and the on-screen distance along the line arrive
 * as varyings from {@link LINE_STRIP_VS}.
 */
export class DashLineAppearance extends PolylineMaterialAppearance {
  constructor(options: { translucent: boolean; material: Material }) {
    super({
      translucent: options.translucent,
      material: options.material,
      vertexShaderSource: lineTileShader(LINE_STRIP_VS),
      fragmentShaderSource: lineTileShader(DASH_LINE_FS),
      renderState: {
        cull: { enabled: false },
      },
    });
  }
}

/** Image lines use the same ground strip and edge coverage as solid lines. */
export class PatternLineAppearance extends PolylineMaterialAppearance {
  readonly uniforms = { u_line_pattern_scale: 0 };
  private readonly _aspect: number;

  constructor(material: Material, aspect: number, zoom: number) {
    super({
      material,
      translucent: true,
      vertexShaderSource: lineTileShader(lineStripShader('pattern')),
      fragmentShaderSource: lineTileShader(`
in vec4 v_color;
in vec2 v_lineDistance;
in float v_gamma_scale;
in float v_width;
in vec2 v_width2;
in float v_blur;
in float v_linesofar;
flat in vec3 v_capTangent;
flat in vec3 v_capDenominator;
flat in vec2 v_capExtent;
${LINE_COVERAGE_SHADER}
void main()
{
    float coverage = lineCoverage();
    czm_materialInput materialInput;
    materialInput.positionToEyeEC = vec3(0.0);
    materialInput.normalEC = vec3(0.0, 0.0, 1.0);
    materialInput.st = vec2(v_linesofar, v_lineDistance.x / max(v_width2.y > 0.0 ? 2.0 * v_width2.x - 1.0 / czm_pixelRatio : v_width, czm_epsilon7) + 0.5);
    czm_material material = czm_getMaterial(materialInput);
    out_FragColor = vec4(material.diffuse + material.emission, material.alpha * v_color.a * coverage);
}
`),
      renderState: {
        cull: { enabled: false },
      },
    });
    this._aspect = aspect;
    this.updateScale(zoom);
  }

  // a_linesofar is a Mercator world fraction. Fit the sprite height to
  // the painted strip and keep its aspect across different source LODs.
  updateScale(zoom: number): void {
    this.uniforms.u_line_pattern_scale = 512 * 2 ** Math.max(0, Math.floor(zoom)) * this._aspect;
  }
}

function lineTileShader(source: string): string {
  return `#define LINE_TILE_CLIP\n${source}`;
}
