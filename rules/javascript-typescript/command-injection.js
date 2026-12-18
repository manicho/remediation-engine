const { exec, execFile, spawn } = require('child_process');
function a(name) {
  // ruleid: re.command-injection.child-process-exec
  exec('ls ' + name);
}
function b(name) {
  // ruleid: re.command-injection.child-process-exec
  exec(`ls ${name}`);
}
function c() {
  // ok: re.command-injection.child-process-exec
  exec('ls -la');
}
function d(name) {
  // ok: re.command-injection.child-process-exec
  execFile('ls', [name]);
}
function e(cmd) {
  // ruleid: re.command-injection.spawn-shell
  spawn(cmd, [], { shell: true });
}
function f(cmd) {
  // ok: re.command-injection.spawn-shell
  spawn('ls', [cmd]);
}
