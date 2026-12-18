function a(el, name) {
  // ruleid: re.xss.dom-sink
  el.innerHTML = '<b>' + name + '</b>';
}
function b(el) {
  // ok: re.xss.dom-sink
  el.innerHTML = '<b>static</b>';
}
function c(el, text) {
  // ok: re.xss.dom-sink
  el.textContent = text;
}
function d(x) {
  // ruleid: re.xss.dom-sink
  document.write(x);
}
function e(el, x) {
  // ruleid: re.xss.dom-sink
  el.insertAdjacentHTML('beforeend', x);
}
app.get('/hello', (req, res) => {
  // ruleid: re.xss.express-reflected
  res.send('<h1>Hello ' + req.query.name + '</h1>');
});
app.get('/safe', (req, res) => {
  // ok: re.xss.express-reflected
  res.send('<h1>Hello ' + escapeHtml(req.query.name) + '</h1>');
});
app.get('/static', (req, res) => {
  // ok: re.xss.express-reflected
  res.send('<h1>Hello</h1>');
});
function Comp({ html }) {
  // ruleid: re.xss.react-dangerously-set-inner-html
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}
function Static() {
  // ok: re.xss.react-dangerously-set-inner-html
  return <div dangerouslySetInnerHTML={{ __html: '<b>x</b>' }} />;
}
