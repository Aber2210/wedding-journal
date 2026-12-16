/* 测试用：在 jsdom 里补 crypto.subtle（用 Node 真实 PBKDF2 实现），
   这样才能走通「加盐哈希校验」的真实路径，而不是降级分支。 */
const nodeCrypto = require("crypto");
module.exports = function installCrypto(win) {
  if (!win.TextEncoder) win.TextEncoder = require("util").TextEncoder;
  win.crypto = win.crypto || {};
  win.crypto.getRandomValues = function (arr) {
    const b = nodeCrypto.randomBytes(arr.length);
    for (let i = 0; i < arr.length; i++) arr[i] = b[i];
    return arr;
  };
  win.crypto.subtle = {
    importKey: function (fmt, key) { return Promise.resolve({ __raw: Buffer.from(key) }); },
    deriveBits: function (params, baseKey, length) {
      const dk = nodeCrypto.pbkdf2Sync(
        Buffer.from(baseKey.__raw), Buffer.from(params.salt),
        params.iterations, length / 8, "sha256");
      return Promise.resolve(new Uint8Array(dk).buffer);
    }
  };
};
