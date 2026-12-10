import { cpSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const canonicalDir = resolve(rootDir, '.agents/skills');
const linkPath = resolve(rootDir, '.claude/skills');

function warn(message: string): void {
  console.warn(`[skills] ${message}`);
}

function createLink(): void {
  mkdirSync(dirname(linkPath), { recursive: true });
  if (process.platform === 'win32') {
    // Junction 不需要开发者模式或管理员权限，但目标必须是绝对路径。
    symlinkSync(canonicalDir, linkPath, 'junction');
  }
  else {
    symlinkSync(relative(dirname(linkPath), canonicalDir), linkPath, 'dir');
  }
}

function createCopy(): void {
  // rmSync 对符号链接/Junction 只删除链接本身，不会进入目标目录。
  rmSync(linkPath, { recursive: true, force: true });
  cpSync(canonicalDir, linkPath, { recursive: true });
}

function main(): void {
  mkdirSync(canonicalDir, { recursive: true });

  const existing = lstatSync(linkPath, { throwIfNoEntry: false });

  if (existing?.isSymbolicLink()) {
    let target: string | undefined;
    try {
      target = realpathSync(linkPath);
    }
    catch {
      // 目标已不存在的链接视为损坏，下面重新创建。
    }
    if (target === realpathSync(canonicalDir)) {
      console.log('[skills] .claude/skills already links to .agents/skills');
      return;
    }
    if (target) {
      warn(`.claude/skills points to ${target}; leaving it unchanged`);
      return;
    }
    rmSync(linkPath, { force: true });
  }
  else if (existing?.isDirectory()) {
    warn('.claude/skills is a regular directory; leaving it unchanged. Remove it and run `pnpm skills:link` to use the canonical directory.');
    return;
  }
  else if (existing) {
    // 旧版仓库曾提交该链接；Windows 在 core.symlinks=false 时会检出成文本文件。
    const content = readFileSync(linkPath, 'utf8').trim();
    const expected = relative(dirname(linkPath), canonicalDir);
    if (content !== expected && content !== canonicalDir) {
      warn('.claude/skills is a regular file with unknown content; leaving it unchanged');
      return;
    }
    rmSync(linkPath, { force: true });
  }

  try {
    createLink();
    console.log('[skills] linked .claude/skills -> .agents/skills');
  }
  catch (error) {
    warn(`could not create a link, copying instead: ${error instanceof Error
      ? error.message
      : String(error)}`);
    try {
      createCopy();
      warn('copied the skills directory; re-run `pnpm skills:link` after updating skills');
    }
    catch (copyError) {
      warn(`could not copy the skills directory: ${copyError instanceof Error
        ? copyError.message
        : String(copyError)}`);
      process.exitCode = 1;
    }
  }
}

main();
