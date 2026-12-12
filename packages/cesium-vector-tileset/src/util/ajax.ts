import { getProtocol } from '../source/protocol-crud';
import { MessageType } from '../worker/messages';
import { isWorker } from '../worker/scope';
import { AbortError, isAbortError, throwIfAborted } from './abort-error';
import { ensureError } from './errors';

/**
 * This is used to identify the global dispatcher id when sending a message from the worker without a target map id.
 */
export const GLOBAL_DISPATCHER_ID = 'global-dispatcher';

export type RequestHeaders = Record<string, string>;

type RequestAdmission = <T>(url: string, controller: AbortController, perform: (controller: AbortController) => Promise<T>) => Promise<T>;

let requestAdmission: RequestAdmission | undefined;

/**
 * Main-thread HTTP waits for Cesium's shared request scheduler. Workers never
 * use it (they forward HTTP to the main thread), so the main-thread Style
 * module registers the scheduler here instead of this shared module importing it into
 * every worker bundle.
 */
export function setRequestAdmission(admission: RequestAdmission): void {
  requestAdmission = admission;
}

function scheduleRequest<T>(url: string, controller: AbortController, perform: (controller: AbortController) => Promise<T>): Promise<T> {
  if (!requestAdmission)
    throw new Error('Main-thread requests require setRequestAdmission() before the first request.');
  return requestAdmission(url, controller, perform);
}

/**
 * A type used to store the tile's expiration date and cache control definition
 */
export interface ExpiryData { cacheControl?: string | null; expires?: Date | string | null; etag?: string }

/**
 * A `RequestParameters` object to be returned from Map.options.transformRequest callbacks.
 * @example
 * ```ts
 * // use transformRequest to modify requests that begin with `http://myHost`
 * transformRequest: function(url, resourceType) {
 *  if (resourceType === 'Source' && url.indexOf('http://myHost') > -1) {
 *    return {
 *      url: url.replace('http', 'https'),
 *      headers: { 'my-custom-header': true },
 *      credentials: 'include'  // Include cookies for cross-origin requests
 *    }
 *   }
 * }
 * ```
 */
export interface RequestParameters {
  /**
   * The URL to be requested.
   */
  url: string;
  /**
   * The headers to be sent with the request.
   */
  headers?: RequestHeaders;
  /**
   * Request method `'GET' | 'POST' | 'PUT'`.
   */
  method?: 'GET' | 'POST' | 'PUT';
  /**
   * Request body.
   */
  body?: string;
  /**
   * Response body type to be returned.
   */
  type?: 'string' | 'json' | 'arrayBuffer' | 'image';
  /**
   * `'same-origin'|'include'` Use 'include' to send cookies with cross-origin requests.
   */
  credentials?: 'same-origin' | 'include';
  /**
   * If `true`, Resource Timing API information will be collected for these transformed requests and returned in a resourceTiming property of relevant data events.
   */
  collectResourceTiming?: boolean;
  /**
   * Parameters supported only by browser fetch API. Property of the Request interface contains the cache mode of the request. It controls how the request will interact with the browser's HTTP cache. (https://developer.mozilla.org/en-US/docs/Web/API/Request/cache)
   */
  cache?: RequestCache;
  /**
   * The referrer policy to use for the request. Controls how much referrer information is sent. (https://developer.mozilla.org/en-US/docs/Web/API/Request/referrerPolicy)
   */
  referrerPolicy?: ReferrerPolicy;
}

/**
 * The response object returned from a successful AJAx request
 */
export type GetResourceResponse<T> = ExpiryData & {
  data: T;
  url?: string;
};

/** A conditional response carries cache metadata, without replacement bytes. */
export type NotModifiedResponse = ExpiryData & {
  notModified: true;
  data?: never;
  url?: string;
};

export type ResourceResponse<T> = (GetResourceResponse<T> & { notModified?: false }) | NotModifiedResponse;

/**
 * An error thrown when a HTTP request results in an error response.
 */
export class AJAXError extends Error {
  /**
   * The response's HTTP status code.
   */
  status: number;

  /**
   * The response's HTTP status text.
   */
  statusText: string;

  /**
   * The request's URL.
   */
  url: string;

  /**
   * The response's body.
   */
  body: Blob;

  /**
   * @param status - The response's HTTP status code.
   * @param statusText - The response's HTTP status text.
   * @param url - The request's URL.
   * @param body - The response's body.
   */
  constructor(status: number, statusText: string, url: string, body: Blob) {
    super(`AJAXError: ${statusText} (${status}): ${url}`);
    this.status = status;
    this.statusText = statusText;
    this.url = url;
    this.body = body;
  }
}

/**
 * Ensure that we're sending the correct referrer from blob URL worker bundles.
 * For files loaded from the local file system, `location.origin` will be set
 * to the string(!) "null" (Firefox), or "file://" (Chrome, Safari, Edge),
 * and we will set an empty referrer. Otherwise, we're using the document's URL.
 * If we're on a blob URL and parent window is cross-origin, parent.location throws
 * SecurityError DOMException, this means we are probably not in blob URL worker bundle.
 */
export function getReferrer(): string | undefined {
  const scope = globalThis;
  if (isWorker(scope))
    return scope.worker.referrer;
  if (window.location.protocol === 'blob:') {
    try {
      return window.parent.location.href;
    }
    catch {}
  }
  return window.location.href;
}

/**
 * Determines whether a URL is a file:// URL. This is obviously the case if it begins
 * with file://. Relative URLs are also file:// URLs iff the original document was loaded
 * via a file:// URL.
 * @param url - The URL to check
 * @returns `true` if the URL is a file:// URL, `false` otherwise
 */
const isFileURL = (url: string): boolean => url.startsWith('file:') || (getReferrer()?.startsWith('file:') === true && !/^\w+:/.test(url));

async function makeFetchRequest(requestParameters: RequestParameters, abortController: AbortController): Promise<ResourceResponse<unknown>> {
  const request = new Request(requestParameters.url, {
    method: requestParameters.method || 'GET',
    body: requestParameters.body,
    credentials: requestParameters.credentials,
    headers: requestParameters.headers,
    cache: requestParameters.cache,
    referrer: getReferrer(),
    referrerPolicy: requestParameters.referrerPolicy,
    signal: abortController.signal,
  });

  // If the user has already set an Accept header, do not overwrite it here
  if (requestParameters.type === 'json' && !request.headers.has('Accept')) {
    request.headers.set('Accept', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(request);
  }
  catch (e) {
    // Pass through AbortErrors for upstream handling. Fetch rejects with a
    // native DOMException whose serialization through the worker channel would
    // throw, so rethrow the registered AbortError class.
    if (isAbortError(e)) {
      throw new AbortError(ensureError(e).message);
    }

    // When the error is due to CORS policy, DNS issue or malformed URL, the fetch call does not resolve but throws a generic TypeError instead.
    // It is preferable to throw an AJAXError so that the Map event "error" can catch it and still have
    // access to the faulty url. In such case, we provide the arbitrary HTTP error code of `0`.
    throw new AJAXError(0, ensureError(e).message, requestParameters.url, new Blob());
  }

  if (response.status === 304 && requestParameters.type === 'arrayBuffer') {
    throwIfAborted(abortController.signal);
    return {
      notModified: true,
      url: response.url,
      cacheControl: response.headers.get('Cache-Control'),
      expires: response.headers.get('Expires'),
      etag: response.headers.get('ETag') ?? undefined,
    };
  }
  if (!response.ok) {
    const body = await response.blob();
    throw new AJAXError(response.status, response.statusText, requestParameters.url, body);
  }
  let parsePromise: Promise<unknown>;
  if ((requestParameters.type === 'arrayBuffer' || requestParameters.type === 'image')) {
    parsePromise = response.arrayBuffer();
  }
  else if (requestParameters.type === 'json') {
    parsePromise = response.json();
  }
  else {
    parsePromise = response.text();
  }
  const result = await parsePromise;
  throwIfAborted(abortController.signal);
  return {
    data: result,
    url: response.url,
    cacheControl: response.headers.get('Cache-Control'),
    expires: response.headers.get('Expires'),
    etag: response.headers.get('ETag') ?? undefined,
  };
}

function makeXMLHttpRequest(requestParameters: RequestParameters, abortController: AbortController): Promise<ResourceResponse<unknown>> {
  return new Promise((resolve, reject) => {
    const xhr: XMLHttpRequest = new XMLHttpRequest();

    xhr.open(requestParameters.method || 'GET', requestParameters.url, true);
    if (requestParameters.type === 'arrayBuffer' || requestParameters.type === 'image') {
      xhr.responseType = 'arraybuffer';
    }
    for (const k in requestParameters.headers) {
      xhr.setRequestHeader(k, requestParameters.headers[k]);
    }
    if (requestParameters.type === 'json') {
      xhr.responseType = 'text';
      // Do not overwrite the user-provided Accept header
      if (!requestParameters.headers?.Accept) {
        xhr.setRequestHeader('Accept', 'application/json');
      }
    }
    xhr.withCredentials = requestParameters.credentials === 'include';
    xhr.onerror = () => {
      reject(new Error(xhr.statusText));
    };
    xhr.onload = () => {
      if (abortController.signal.aborted) {
        return;
      }
      if (xhr.status === 304 && requestParameters.type === 'arrayBuffer') {
        resolve({
          notModified: true,
          url: xhr.responseURL || requestParameters.url,
          cacheControl: xhr.getResponseHeader('Cache-Control'),
          expires: xhr.getResponseHeader('Expires'),
          etag: xhr.getResponseHeader('ETag') ?? undefined,
        });
        return;
      }
      if (((xhr.status >= 200 && xhr.status < 300) || xhr.status === 0) && xhr.response !== null) {
        let data: unknown = xhr.response;
        if (requestParameters.type === 'json') {
          // We're manually parsing JSON here to get better error messages.
          try {
            data = JSON.parse(xhr.response);
          }
          catch (err) {
            reject(err);
            return;
          }
        }
        resolve({
          data,
          url: xhr.responseURL || requestParameters.url,
          cacheControl: xhr.getResponseHeader('Cache-Control'),
          expires: xhr.getResponseHeader('Expires'),
          etag: xhr.getResponseHeader('ETag') ?? undefined,
        });
      }
      else {
        const body = new Blob([xhr.response], { type: xhr.getResponseHeader('Content-Type') ?? undefined });
        reject(new AJAXError(xhr.status, xhr.statusText, requestParameters.url, body));
      }
    };
    abortController.signal.addEventListener('abort', () => {
      xhr.abort();
      reject(new AbortError(abortController.signal.reason));
    });
    xhr.send(requestParameters.body);
  });
}

/**
 * We're trying to use the Fetch API if possible. However, requests for resources with the file:// URI scheme don't work with the Fetch API.
 * In this case we unconditionally use XHR on the current thread since referrers don't matter.
 * This method can also use the registered method if `addProtocol` was called.
 * @param requestParameters - The request parameters
 * @param abortController - The abort controller allowing to cancel the request
 * @returns a promise resolving to the response, including cache control and expiry data
 */
export async function makeRequest(requestParameters: RequestParameters, abortController: AbortController): Promise<ResourceResponse<unknown>> {
  throwIfAborted(abortController.signal);
  if (requestParameters.url.includes('://') && !(/^https?:|^file:/.test(requestParameters.url))) {
    const protocolLoadFn = getProtocol(requestParameters.url);
    if (protocolLoadFn) {
      const response = await protocolLoadFn(requestParameters, abortController);
      if (!response.data && requestParameters.type === 'arrayBuffer') {
        // A successful array buffer request should always return data even if empty
        return Object.assign(response, {
          data: new ArrayBuffer(0),
        });
      }
      return response;
    }
    const scope = globalThis;
    if (isWorker(scope) && scope.worker.channel) {
      return scope.worker.channel.sendAsync({ type: MessageType.getResource, data: requestParameters, targetMapId: GLOBAL_DISPATCHER_ID }, abortController);
    }
  }
  if (!isFileURL(requestParameters.url)) {
    const scope = globalThis;
    // Worker-local schedulers cannot share the scene's terrain/imagery slots.
    // Admit HTTP on the main thread even when the worker supports Fetch.
    if (isWorker(scope)
      && /^https?:$/.test(new URL(requestParameters.url, scope.worker.referrer).protocol)) {
      return scope.worker.channel.sendAsync({ type: MessageType.getResource, data: requestParameters, targetMapId: GLOBAL_DISPATCHER_ID }, abortController);
    }
    if (typeof fetch === 'function' && typeof Request === 'function' && Object.hasOwn(Request.prototype, 'signal')) {
      if (isWorker(scope))
        return makeFetchRequest(requestParameters, abortController);
      return scheduleRequest(requestParameters.url, abortController, controller => makeFetchRequest(requestParameters, controller));
    }
    if (isWorker(scope) && scope.worker.channel) {
      return scope.worker.channel.sendAsync({
        type: MessageType.getResource,
        data: requestParameters,
        mustQueue: true,
        targetMapId: GLOBAL_DISPATCHER_ID,
      }, abortController);
    }
  }
  if (isWorker(globalThis))
    return makeXMLHttpRequest(requestParameters, abortController);
  return scheduleRequest(requestParameters.url, abortController, controller => makeXMLHttpRequest(requestParameters, controller));
}

export function getJSON<T>(requestParameters: RequestParameters, abortController: AbortController): Promise<GetResourceResponse<T>> {
  return makeRequest(Object.assign(requestParameters, { type: 'json' }), abortController).then(response => ({
    ...response,
    data: response.data as T,
  }));
}

export function getArrayBuffer(requestParameters: RequestParameters, abortController: AbortController): Promise<ResourceResponse<ArrayBuffer>> {
  return makeRequest(Object.assign(requestParameters, { type: 'arrayBuffer' }), abortController).then(response => response.notModified
    ? response
    : {
        ...response,
        data: response.data as ArrayBuffer,
      });
}

/**
 * Determines whether a URL is same origin as the current location. Supports relative URLs too.
 *
 * A relative URL "/foo" or "./foo" will throw exception in URL's ctor,
 * try-catch is expansive so just use a heuristic check to avoid it
 *
 * - Relative URL and empty URL are always same origin.
 * - data URL containing an image is always same origin.
 * - blob URL is checked using `URL` constructor by its parent URL; opaque blob URL is never same origin.
 * - Absolute URL is checked using `URL` constructor.
 *
 * Checks blob URL before relative URL because opaque blob URL does not contain `://` too.
 *
 * @param inComingUrl - The URL to check
 * @returns `true` if the URL is same origin as current location, `false` otherwise
 */
export function sameOrigin(inComingUrl: string): boolean {
  if (!inComingUrl)
    return true; // empty URL
  if (inComingUrl.startsWith('data:image/'))
    return true; // data image URL
  if (inComingUrl.startsWith('blob:')) { // blob URL
    inComingUrl = inComingUrl.slice(5);
    if (inComingUrl.startsWith('null'))
      return false; // opaque blob URL
  }
  if (inComingUrl.indexOf('://') <= 0)
    return true; // relative URL
  const urlObj = new URL(inComingUrl);
  const locationObj = window.location;
  return urlObj.protocol === locationObj.protocol && urlObj.host === locationObj.host;
}

export function getVideo(urls: string[]): Promise<HTMLVideoElement> {
  const video: HTMLVideoElement = window.document.createElement('video');
  video.muted = true;
  return new Promise((resolve) => {
    video.onloadstart = () => {
      resolve(video);
    };
    for (const url of urls) {
      const s: HTMLSourceElement = window.document.createElement('source');
      if (!sameOrigin(url)) {
        video.crossOrigin = 'Anonymous';
      }
      s.src = url;
      video.appendChild(s);
    }
  });
}

/**
 * Parses data from 'Cache-Control' headers.
 *
 * @param cacheControl - Value of 'Cache-Control' header
 * @returns object containing parsed header info.
 */

export function parseCacheControl(cacheControl: string): Record<string, string | number | true> {
  // Taken from [Wreck](https://github.com/hapijs/wreck)
  // The character class intentionally excludes control characters per RFC 7230 token rules.
  // eslint-disable-next-line no-control-regex
  const re = /(?:^|\s*,\s*)([^\x00-\x20()<>@,;:\\"/[\]?={}\x7F]+)(?:=(?:([^\x00-\x20()<>@,;:\\"/[\]?={}\x7F]+)|"((?:[^"\\]|\\.)*)"))?/g;

  const header: Record<string, string | number | true> = {};
  cacheControl.replace(re, (_match: string, key: string, unquotedValue?: string, quotedValue?: string) => {
    const value = unquotedValue || quotedValue;
    header[key] = value
      ? value.toLowerCase()
      : true;
    return '';
  });

  const maxAgeValue = header['max-age'];
  if (typeof maxAgeValue === 'string') {
    const maxAge = Number.parseInt(maxAgeValue, 10);
    if (Number.isNaN(maxAge)) {
      delete header['max-age'];
    }
    else {
      header['max-age'] = maxAge;
    }
  }

  return header;
}
