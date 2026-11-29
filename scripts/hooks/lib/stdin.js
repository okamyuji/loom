'use strict';

// 標準入力を max 文字（UTF-16 の単位。バイト数ではない）まで読み、超えた分は捨てる。超えて捨てたかどうかを truncated で返す。
// 切れた JSON は読めず、読めない入力を通す門では、長いコマンドで門を素通りできてしまう。切れたときの扱いは呼び出し側が決める。
function readStdin(max, done) {
  let raw = '';
  let truncated = false;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    if (raw.length + d.length > max) truncated = true;
    if (raw.length < max) raw += d.substring(0, max - raw.length);
  });
  process.stdin.on('end', () => done(raw.replace(/^﻿/, ''), truncated));
}

module.exports = { readStdin };
