/*
 * 批量輸入參數解析（E-535）。純函式，server 與 http 頁共用。
 *
 * 一般行：去行尾分號，第一個空格切成名稱／值（沿用舊規則）。
 * 區塊：某行出現未閉合的 "{" 時，從該行到對應的 "}" 合併成一筆參數，
 *       名稱是第一個詞，值是其餘文字（保留換行與內部分號），結尾 "}" 不加分號。
 * 引號內、${var}、# 註解裡的大括號不計入深度；# 在詞首（行首、空白或 ; { } 之後）才算註解。
 * 大括號不成對時整段照舊規則逐行處理，並回傳 unbalanced: true 讓頁面提示。
 */
(function(global) {
	'use strict';

	/** 計算一行裡未被引號、${...}、# 註解包住的大括號淨深度變化；minDepth 是掃描途中的最低值 */
	function braceDelta(line) {
		var delta = 0, minDepth = 0, quote = null, varEnd = -1;
		for (var i = 0; i < line.length; i++) {
			var ch = line.charAt(i);
			if (quote) {
				if (ch === '\\') { i++; continue; }
				if (ch === quote) quote = null;
				continue;
			}
			if (ch === '"' || ch === "'") { quote = ch; continue; }
			// E-542：比照 nginx，# 在詞首才是註解（行首、空白後，或緊接 ; { } 之後）；夾在詞中間是一般字元
			if (ch === '#' && (i === 0 || (i - 1 !== varEnd && /[\s;{}]/.test(line.charAt(i - 1))))) break;
			if (ch === '$' && line.charAt(i + 1) === '{') {
				var close = line.indexOf('}', i + 2);
				if (close > 0) { i = close; varEnd = close; continue; }
			}
			if (ch === '{') delta++;
			else if (ch === '}') {
				delta--;
				if (delta < minDepth) minDepth = delta;
			}
		}
		return { delta: delta, minDepth: minDepth };
	}

	function splitLine(line) {
		if (line.endsWith(';')) {
			line = line.substring(0, line.length - 1).trim();
		}
		var spaceIndex = line.indexOf(' ');
		if (spaceIndex > 0) {
			return { name: line.substring(0, spaceIndex), value: line.substring(spaceIndex + 1).trim() };
		}
		return { name: line, value: '' };
	}

	function splitBlock(lines) {
		var last = lines.length - 1;
		lines[last] = lines[last].replace(/;+\s*$/, '');
		var first = lines[0];
		var m = /^(\S+)\s*([\s\S]*)$/.exec(first);
		var rest = [m[2]].concat(lines.slice(1));
		return { name: m[1], value: rest.join('\n').trim() };
	}

	function lineByLine(lines) {
		var items = [];
		for (var i = 0; i < lines.length; i++) {
			var line = lines[i].trim();
			if (line !== '') items.push(splitLine(line));
		}
		return items;
	}

	function parseBatchParams(text) {
		var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
		var items = [], block = null, depth = 0;
		for (var i = 0; i < lines.length; i++) {
			var line = lines[i].trim();
			if (line === '' && !block) continue;
			var d = braceDelta(line);
			if (!block) {
				if (d.minDepth < 0) return { items: lineByLine(lines), unbalanced: true };
				if (d.delta > 0) {
					block = [line];
					depth = d.delta;
					continue;
				}
				items.push(splitLine(line));
				continue;
			}
			if (line === '') continue;
			if (depth + d.minDepth < 0) return { items: lineByLine(lines), unbalanced: true };
			// 值內保留可讀的縮排；實際輸出由後端 formatConf 重新縮排
			var level = line.charAt(0) === '}' ? depth - 1 : depth;
			block.push(new Array(level + 1).join('    ') + line);
			depth += d.delta;
			if (depth === 0) {
				items.push(splitBlock(block));
				block = null;
			}
		}
		if (block) return { items: lineByLine(lines), unbalanced: true };
		return { items: items, unbalanced: false };
	}

	var api = { parseBatchParams: parseBatchParams };
	if (typeof module !== 'undefined' && module.exports) module.exports = api;
	global.parseBatchParams = parseBatchParams;
})(typeof window !== 'undefined' ? window : globalThis);
