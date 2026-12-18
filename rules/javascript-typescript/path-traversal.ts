import fs from 'fs';
export function h(req: any) {
  // ruleid: re.path-traversal.request-to-fs
  return fs.readFileSync(`/srv/${req.query.file}`);
}
