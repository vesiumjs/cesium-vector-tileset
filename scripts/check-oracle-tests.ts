import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// 上游对照测试直接导入 maplibre-gl/src 的 TypeScript 源码。这些源码按上游自己的宽松配置编写，
// 在本仓库严格配置下有数千条与本项目无关的诊断，因此 tsconfig.test.json 把对照测试排除在
// `vue-tsc --build` 之外。这里用同一份编译选项建立程序，但只向检查器请求对照测试文件自身的
// 诊断：检查器按需解析被引用的上游声明，不报告上游文件内部的错误。
const rootDir = fileURLToPath(new URL('..', import.meta.url));
const configPath = resolve(rootDir, 'tsconfig.test.json');
const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  },
});
if (!config)
  throw new Error(`Cannot read ${configPath}`);
// tsconfig.test.json 的 exclude 列表就是对照测试清单，避免两处维护。
const oracleFiles = (config.raw as { exclude: string[] }).exclude.map(file => resolve(rootDir, file));
const program = ts.createProgram({
  rootNames: [
    ...config.fileNames,
    ...oracleFiles,
  ],
  options: {
    ...config.options,
    composite: false,
    incremental: false,
    noEmit: true,
  },
});
const diagnostics = oracleFiles.flatMap((file) => {
  const sourceFile = program.getSourceFile(file);
  if (!sourceFile)
    throw new Error(`Oracle test ${file} is missing`);
  return [
    ...program.getSyntacticDiagnostics(sourceFile),
    ...program.getSemanticDiagnostics(sourceFile),
  ];
});
if (diagnostics.length > 0) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: fileName => fileName,
    getCurrentDirectory: () => rootDir,
    getNewLine: () => '\n',
  }));
  process.exitCode = 1;
}
