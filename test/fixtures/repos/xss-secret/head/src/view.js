'use strict';
// Introduced by the pull request: untrusted data written to an HTML sink.
exports.render = (el, name) => {
  el.innerHTML = '<h1>Hello ' + name + '</h1>';
};
