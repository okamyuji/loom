'use strict';

const os = require('os');
const path = require('path');

// CLAUDE_PLUGIN_DATA はプラグインの更新後も残る置き場。無いとき（plugin 外の起動）は従来の ~/.claude/state を使う。
function stateDir(name) {
  const data = process.env.CLAUDE_PLUGIN_DATA;
  return data ? path.join(data, name) : path.join(os.homedir(), '.claude', 'state', name);
}

module.exports = { stateDir };
