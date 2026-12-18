const fs = require('fs');
const path = require('path');
app.get('/file', (req, res) => {
  // ruleid: re.path-traversal.request-to-fs
  res.sendFile(path.join('/srv/files', req.query.name));
});
app.get('/read', (req, res) => {
  // ruleid: re.path-traversal.request-to-fs
  fs.readFile('/srv/data/' + req.params.id, 'utf8', () => {});
});
app.get('/safe', (req, res) => {
  // ok: re.path-traversal.request-to-fs
  res.sendFile(path.join('/srv/files', path.basename(req.query.name)));
});
app.get('/static', (req, res) => {
  // ok: re.path-traversal.request-to-fs
  res.sendFile('/srv/files/index.html');
});
