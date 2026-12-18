import * as cp from 'node:child_process';
export function a(name: string) {
  // ruleid: re.command-injection.child-process-exec
  cp.execSync('rm -rf ' + name);
}
