// CodeMirror 編輯器實例
var cmLeft = null;
var cmRight = null;
var isEditMode = false;

// CodeMirror 通用配置
var cmOptions = {
	mode: 'nginx',
	theme: 'monokai',
	lineNumbers: true,
	lineWrapping: false,
	tabSize: 4,
	indentUnit: 4,
	matchBrackets: true,
};

$(function() {
	// 初始化左側 CodeMirror（可編輯）
	cmLeft = CodeMirror.fromTextArea(document.getElementById('nginxContent'), Object.assign({}, cmOptions, {
		readOnly: false
	}));

	// 初始化右側 CodeMirror（唯讀）
	cmRight = CodeMirror.fromTextArea(document.getElementById('org'), Object.assign({}, cmOptions, {
		readOnly: true
	}));

	loadOrg();
	loadConf();

	form.on('switch(decompose)', function(data) {
		var elem = data.elem;
		var enabling = elem.checked;
		if (isEditMode) {
			layer.msg(confStr.exitEditConfirm);
			data.elem.checked = !data.elem.checked;
			form.render();
			return;
		}

		$.ajax({
			type: 'POST',
			url: ctx + '/adminPage/conf/decompose',
			data: {
				decompose: enabling
			},
			dataType: 'json',
			success: function(data) {
				if (data.success) {
					loadConf();
					loadOrg();
				} else if (notPermitted(data)) {
					layer.alert(data.msg);
					elem.checked = !enabling;
					form.render();
				} else {
					layer.msg(data.msg);
				}
			},
			error: function() {
				layer.alert(commonStr.errorInfo);
			}
		});
	});

	nginxStatus();
})

// 後端的無權限回應：顯示 msg 後就停止，不退回別的端點、不接著做下一步（E-636）
function notPermitted(data) {
	return data.success === false && data.status === '401';
}

function nginxStatus() {

	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/nginxStatus',
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				$("#nginxStatus").html(data.obj);
			}
		},
		error: function() {

		}
	});
}

function buildJson() {
	var json = {};
	json.nginxPath = $("#nginxPath").val();
	json.nginxContent = Base64.encode(cmLeft.getValue());
	json.subContent = [];
	json.subName = [];
	$("textarea[name='subContent']").each(function() {
		json.subContent.push(Base64.encode($(this).val()));
	})
	$("input[name='subName']").each(function() {
		json.subName.push($(this).val());
	})
	return json;
}

function replace() {
	if ($("#nginxPath").val() == '') {
		layer.msg(confStr.jserror2);
		return;
	}

	// 欄位剛改過時存檔可能還在路上：等它回來，回應裡沒有 nginxPath 就不替換（E-634）
	afterPathSaved(function(saved) {
		if (saved != null && !(saved.obj && hasPathValue(saved.obj.nginxPath))) {
			return;
		}

		var json = buildJson();

		$.ajax({
			type: 'POST',
			url: ctx + '/adminPage/conf/replace',
			data: {
				json: JSON.stringify(json)
			},
			dataType: 'json',
			success: function(data) {
				if (data.success) {
					layer.msg(data.obj);
					loadOrg();

					if (isEditMode) {
						isEditMode = false;
						$("#editModeBtn").show();
						$("#exitEditBtn").hide();
						$("#editModeBanner").hide();
						$(".CodeMirror").first().css("border", "1px solid #444");
						loadConf();
					}
				} else {
					layer.alert(data.msg);
				}
			},
			error: function() {
				layer.alert(commonStr.errorInfo);
			}
		});
	});
}


function loadConf(done) {
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/loadConf',
		data: {

		},
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				var confExt = data.obj
				cmLeft.setValue(confExt.conf);

				var box = $("#nginxContentOther").empty();
				for (var i = 0; i < confExt.fileList.length; i++) {
					var confFile = confExt.fileList[i];
					box.append(buildSubTitle(confFile.name));
					box.append($('<textarea class="layui-textarea conf sub" name="subContent" style="height: 200px; resize: none;" spellcheck="false"></textarea>').val(confFile.conf));
					box.append($('<input type="hidden" name="subName">').val(confFile.name));
				}
				if (typeof done === 'function') {
					done();
				}
			} else {
				layer.alert(data.msg);
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

function loadOrg() {

	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/loadOrg',
		data: {
			nginxPath: $("#nginxPath").val()
		},
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				var confExt = data.obj
				cmRight.setValue(confExt.conf);

				var box = $("#orgOther").empty();
				for (var i = 0; i < confExt.fileList.length; i++) {
					var confFile = confExt.fileList[i];
					box.append(buildSubTitle(confFile.name));
					box.append($('<textarea class="layui-textarea org sub" style="height: 200px; resize: none; background-color: #ededed;" readonly="readonly" spellcheck="false"></textarea>').val(confFile.conf));
				}
			} else {
				layer.alert(data.msg);
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

// 子檔標題：檔名只當文字，點一下只收合／展開緊接在後的那個 textarea
function buildSubTitle(name) {
	return $('<div class="title"></div>').text(name + ' ▼').on('click', function() {
		$(this).next('textarea').toggle();
	});
}

function check() {
	if ($("#nginxPath").val() == '') {
		layer.msg(confStr.jserror2);
		return;
	}

	if ($("#nginxExe").val() == '') {
		layer.msg(confStr.jserror3);
		return;
	}

	if ($("#nginxExe").val().indexOf('/') > -1 || $("#nginxExe").val().indexOf('\\') > -1) {
		if ($("#nginxDir").val() == '') {
			layer.msg(confStr.jserror4);
			return;
		}
	}

	var json = buildJson();

	showLoad();
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/checkDetail',
		data: {
			nginxPath: $("#nginxPath").val(),
			nginxExe: $("#nginxExe").val(),
			nginxDir: $("#nginxDir").val(),
			json: JSON.stringify(json)
		},
		dataType: 'json',
		success: function(data) {
			if (notPermitted(data)) {
				closeLoad();
				layer.alert(data.msg);
				return;
			}
			if (!data.success || !data.obj || typeof data.obj.passed !== 'boolean') {
				// 舊版遠端節點沒有 checkDetail：退回舊的 check
				checkLegacy(json);
				return;
			}
			closeLoad();
			// 逾時表示沒驗證完，不是語法錯誤，不提供 AI 修正（E-538）
			var showAi = !data.obj.passed && !data.obj.timedOut && aiFixAvailable();
			var content = parseNginxErrors(data.obj.html);
			if (showAi) {
				content += '<div style="margin-top:10px;"><button type="button" class="layui-btn layui-btn-sm layui-btn-normal" id="aiFixBtn">' + aiStr.fixButton + '</button></div>';
			}
			layer.open({
				type: 0,
				area: ['810px', '500px'],
				content: content,
				success: function(layero, index) {
					$(layero).find('#aiFixBtn').on('click', function() {
						layer.close(index);
						requestAiFix();
					});
				}
			});
		},
		error: function() {
			checkLegacy(json);
		}
	});
}

/** 原本的 check 流程（回應只有 HTML），給舊版遠端節點用 */
function checkLegacy(json) {
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/check',
		data: {
			nginxPath: $("#nginxPath").val(),
			nginxExe: $("#nginxExe").val(),
			nginxDir: $("#nginxDir").val(),
			json: JSON.stringify(json)
		},
		dataType: 'json',
		success: function(data) {
			closeLoad();
			if (data.success) {
				layer.open({
					type: 0,
					area: ['810px', '500px'],
					content: parseNginxErrors(data.obj)
				});
			} else if (notPermitted(data)) {
				layer.alert(data.msg);
			}
		},
		error: function() {
			closeLoad();
			layer.alert(commonStr.errorInfo);
		}
	});
}

function reload() {
	if ($("#nginxPath").val() == '') {
		layer.msg(confStr.jserror2);
		return;
	}

	if ($("#nginxExe").val() == '') {
		layer.msg(confStr.jserror3);
		return;
	}

	if ($("#nginxExe").val().indexOf('/') > -1 || $("#nginxExe").val().indexOf('\\') > -1) {
		if ($("#nginxDir").val() == '') {
			layer.msg(confStr.jserror4);
			return;
		}
	}

	showLoad();
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/reload',
		data: {
			nginxPath: $("#nginxPath").val(),
			nginxExe: $("#nginxExe").val(),
			nginxDir: $("#nginxDir").val()
		},
		dataType: 'json',
		success: function(data) {
			closeLoad();
			if (data.success) {
				layer.open({
					type: 0,
					area: ['810px', '500px'],
					content: parseNginxErrors(data.obj)
				});
			} else if (notPermitted(data)) {
				layer.alert(data.msg);
			}
		},
		error: function() {
			closeLoad();
			layer.alert(commonStr.errorInfo);
		}
	});

}


// 還沒回來的最後一次路徑存檔（Promise，永遠 resolve 為 { ok, data }）；沒有就是 null（E-634）
var pathSaving = null;

function hasPathValue(value) {
	return value !== null && value !== undefined && value !== '';
}

// 等最後一次存檔回來：沒有存檔在路上就立刻 next(null)；成功回來 next(回應)；連線失敗不呼叫 next
function afterPathSaved(next) {
	if (pathSaving == null) {
		next(null);
		return;
	}
	pathSaving.then(function(result) {
		if (result.ok) next(result.data);
	});
}

// 一次只送一個存檔：前一個結束（成功或失敗）才送，送出當下才讀欄位值
function saveCmd(onSaved) {
	var previous = pathSaving;
	var current = null;

	var send = function() {
		return new Promise(function(resolve) {
			try {
				$.ajax({
					type: 'POST',
					url: ctx + '/adminPage/conf/saveCmd',
					data: {
						nginxExe: $("#nginxExe").val(),
						nginxDir: $("#nginxDir").val(),
						nginxPath: $("#nginxPath").val()
					},
					dataType: 'json',
					success: function(data) {
						try {
							if (data && !data.success) layer.msg(data.msg);
							if (typeof onSaved === 'function') onSaved(data);
						} finally {
							resolve({ ok: true, data: data });
						}
					},
					error: function() {
						layer.alert(commonStr.errorInfo);
						resolve({ ok: false });
					}
				});
			} catch (e) {
				resolve({ ok: false });
			}
		});
	};

	current = (previous == null ? send() : previous.then(send)).then(function(result) {
		if (pathSaving === current) pathSaving = null;
		return result;
	});
	pathSaving = current;
}



function selectRootCustom(inputId) {
	rootSelect.selectOne(function callBack(val) {
		$("#" + inputId).val(val);
		if (inputId === 'nginxPath') {
			saveCmd(function(data) {
				if (data && data.obj && hasPathValue(data.obj.nginxPath)) loadOrg();
			});
		} else {
			saveCmd();
		}
	});
}


function diffUsingJS() {
	// get the baseText and newText values from the two CodeMirror editors
	var base = difflib.stringAsLines(cmRight.getValue());
	var newtxt = difflib.stringAsLines(cmLeft.getValue());

	var sm = new difflib.SequenceMatcher(base, newtxt);
	var opcodes = sm.get_opcodes();
	var diffoutputdiv = $("#diffoutput");
	while (diffoutputdiv.firstChild) {
		diffoutputdiv.removeChild(diffoutputdiv.firstChild);
	}

	diffoutputdiv.html("");
	diffoutputdiv.append(diffview.buildView({
		baseTextLines: base,
		newTextLines: newtxt,
		opcodes: opcodes,
		baseTextName: confStr.build,
		newTextName: confStr.target,
		viewType: 1
	}));

	layer.open({
		type: 1,
		title: false,
		area: ['1000px', '90%'],
		content: $('#diffoutput')
	});
}

function runCmd(type) {
	showLoad();
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/getLastCmd',
		data: {
			type: type
		},
		dataType: 'json',
		success: function(data) {
			closeLoad();
			if (data.success) {
				$("#nginxStop").hide();
				$("#nginxStart").hide();

				var dir = "";
				if ($("#nginxDir").val() != '') {
					dir = " -p " + $("#nginxDir").val();
				}

				$("#startNormal").attr("title", $("#nginxExe").val() + " -c " + $("#nginxPath").val() + dir);
				$("#stopNormal").attr("title", $("#nginxExe").val() + " -s stop" + dir);

				var cmd = data.obj;
				if (type == 'cmdStop') {
					$("#nginxStop").show();
					$("#stopNormal").prop("checked", true);

					$("#nginxStop input[name='cmd']").each(function() {
						if ($(this).attr("title") == cmd || $(this).attr("id") == cmd) {
							$(this).prop("checked", true);
						}
					})
				} else {
					$("#nginxStart").show();
					$("#startNormal").prop("checked", true);

					$("#nginxStart input[name='cmd']").each(function() {
						if ($(this).attr("title") == cmd || $(this).attr("id") == cmd) {
							$(this).prop("checked", true);
						}
					})
				}

				form.render();


				layer.open({
					type: 1,
					title: confStr.runCmd,
					area: ['750px', '400px'],
					content: $('#cmdForm')
				});
			}
		},
		error: function() {
			closeLoad();
		}
	});



}

function runCmdOver() {
	var cmd = "";
	var type = "";
	$("input[name='cmd']").each(function() {
		if ($(this).prop("checked")) {
			if ($(this).attr("id") == 'stopNormal') {
				cmd = "stopNormal";
			} else if ($(this).attr("id") == 'startNormal') {
				cmd = "startNormal";
			} else {
				cmd = $(this).attr("title");
			}

			type = $(this).attr("lang");
		}
	})

	showLoad();
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/runCmd',
		data: {
			cmd: cmd,
			type: type
		},
		dataType: 'json',
		success: function(data) {
			closeLoad();
			if (notPermitted(data)) {
				layer.alert(data.msg);
				return;
			}
			if (data.success) {
				layer.open({
					type: 0,
					area: ['810px', '500px'],
					content: parseNginxErrors(data.obj)
				});
			}

			setTimeout(function() {
				nginxStatus();
			}, 3000);
		},
		error: function() {
			closeLoad();
		}
	});
}


function showBak() {

	layer.open({
		type: 2,
		title: bakStr.bakFile,
		area: ['900px', '90%'],
		content: ctx + "/adminPage/bak"
	});
}

// ── A1: 編輯模式 ──

function enterEditMode() {
	layer.confirm(confStr.editModeConfirm, {
		btn: [commonStr.submit, commonStr.close]
	}, function(index) {
		layer.close(index);
		isEditMode = true;

		// 複製右側（實際 conf）到左側
		cmLeft.setValue(cmRight.getValue());

		// 同步子檔案（decompose 模式下）
		$("textarea.org.sub").each(function(i) {
			var leftSub = $("textarea.conf.sub").eq(i);
			if (leftSub.length) {
				leftSub.val($(this).val());
			}
		});

		// UI 切換
		$("#editModeBtn").hide();
		$("#exitEditBtn").show();
		$("#editModeBanner").show();
		$(".CodeMirror").first().css("border", "2px solid #FF5722");
	});
}

function exitEditMode() {
	layer.confirm(confStr.exitEditConfirm, {
		btn: [commonStr.submit, commonStr.close]
	}, function(index) {
		layer.close(index);
		isEditMode = false;

		// 恢復生成的 conf
		loadConf();

		// UI 切換
		$("#editModeBtn").show();
		$("#exitEditBtn").hide();
		$("#editModeBanner").hide();
		$(".CodeMirror").first().css("border", "1px solid #444");
	});
}

// ── A2: Nginx 錯誤診斷 ──

function parseNginxErrors(html) {
	var patterns = [
		[/unknown directive "([^"]+)"/i,                  'diagUnknownDir',    'diagUnknownDirTip'],
		[/host not found in upstream "([^"]+)"/i,         'diagUpstream',      'diagUpstreamTip'],
		[/bind\(\) to [^:]+:(\d+) failed/i,              'diagBindFail',      'diagBindFailTip'],
		[/open\(\) "[^"]+" failed \(2: No such file/i,   'diagFileNotFound',  'diagFileNotFoundTip'],
		[/SSL: error:/i,                                  'diagSslError',      'diagSslErrorTip'],
		[/ssl_certificate.*No such file/i,                'diagSslError',      'diagSslErrorTip'],
		[/zero size shared memory zone/i,                 'diagZeroZone',      'diagZeroZoneTip'],
		[/duplicate location "([^"]+)"/i,                 'diagDupLocation',   'diagDupLocationTip'],
		[/conflicting server name "([^"]+)"/i,            'diagDupServer',     'diagDupServerTip'],
		[/nginx\.pid|open\(\).*\.pid.*failed|PID|cannot find the file/i, 'diagPidError', 'diagPidErrorTip'],
		[/the "ssl" directive is deprecated/i,            'diagSslDeprecated', 'diagSslDeprecatedTip'],
		[/\(13: Permission denied\)/i,                    'diagPermission',    'diagPermissionTip'],
		[/\(1: Operation not permitted\)/i,               'diagPermission',    'diagPermissionTip'],
		[/unexpected end of file|unexpected "}"|invalid number of arguments|invalid parameter/i, 'diagSyntaxError', 'diagSyntaxErrorTip']
	];

	// 去除 HTML 標籤後做正則匹配
	var plainText = decodeEntities(html.replace(/<[^>]+>/g, ' '));

	var matches = [];
	for (var i = 0; i < patterns.length; i++) {
		var m = plainText.match(patterns[i][0]);
		if (m) {
			matches.push({
				detail: m[1] || '',
				desc: confStr[patterns[i][1]],
				tip: confStr[patterns[i][2]]
			});
		}
	}

	if (matches.length === 0) {
		return html;
	}

	var diagHtml = '<hr style="margin:10px 0; border-color:#eee;">'
		+ '<div style="background:#fff3e0; border-left:4px solid #FF9800; padding:10px 15px; margin-top:5px; border-radius:0 4px 4px 0;">'
		+ '<div style="font-weight:bold; font-size:14px; color:#E65100; margin-bottom:8px;">'
		+ '\u26A0 ' + confStr.diagTitle
		+ '</div>';

	for (var j = 0; j < matches.length; j++) {
		var item = matches[j];
		diagHtml += '<div style="margin-bottom:8px; padding:6px 10px; background:#fff8e1; border-radius:3px;">'
			+ '<div style="font-weight:bold; color:#E65100;">'
			+ item.desc
			+ (item.detail ? ' <code style="background:#ffecb3; padding:1px 4px; border-radius:2px;">' + escapeHtml(item.detail) + '</code>' : '')
			+ '</div>'
			+ '<div style="color:#666; margin-top:3px;">'
			+ item.tip
			+ '</div>'
			+ '</div>';
	}

	diagHtml += '</div>';
	return html + diagHtml;
}

// ── Test Connectivity ──

function testConnectivity() {
	showLoad();
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/conf/testConnectivity',
		dataType: 'json',
		success: function(data) {
			closeLoad();
			if (data.success) {
				showConnectivityResults(data.obj);
			} else {
				layer.alert(data.msg || commonStr.errorInfo);
			}
		},
		error: function() {
			closeLoad();
			layer.alert(commonStr.errorInfo);
		}
	});
}

function showConnectivityResults(results) {
	if (!results || results.length === 0) {
		layer.msg(confStr.testConnNoTarget);
		return;
	}

	var okCount = 0;
	var failCount = 0;

	var html = '<div style="padding: 15px;">';
	html += '<table class="layui-table" lay-size="sm">';
	html += '<thead><tr>';
	html += '<th>' + confStr.testConnServer + '</th>';
	html += '<th>' + confStr.testConnLocation + '</th>';
	html += '<th>' + confStr.testConnDest + '</th>';
	html += '<th style="width:80px; text-align:center;">' + confStr.testConnStatus + '</th>';
	html += '</tr></thead>';
	html += '<tbody>';

	for (var i = 0; i < results.length; i++) {
		var r = results[i];
		var isOk = (r.status === 'OK');
		if (isOk) okCount++; else failCount++;

		var statusHtml = isOk
			? '<span style="color:#5FB878;font-weight:bold;">&#10004; OK</span>'
			: '<span style="color:#FF5722;font-weight:bold;">&#10008; FAIL</span>';

		html += '<tr' + (isOk ? '' : ' style="background-color:#FFF3E0;"') + '>';
		html += '<td>' + escapeHtml(r.server) + '</td>';
		html += '<td>' + escapeHtml(r.location) + '</td>';
		html += '<td><code>' + escapeHtml(r.destination) + '</code></td>';
		html += '<td style="text-align:center;">' + statusHtml + '</td>';
		html += '</tr>';
	}

	html += '</tbody></table>';

	html += '<div style="margin-top:10px; padding:8px 12px; background:#f7f7f7; border-radius:4px;">';
	html += confStr.testConnSummary + ': ';
	html += '<span style="color:#5FB878; font-weight:bold;">' + okCount + ' OK</span>';
	html += ' / ';
	html += '<span style="color:' + (failCount > 0 ? '#FF5722' : '#5FB878') + '; font-weight:bold;">' + failCount + ' FAIL</span>';
	html += '</div>';
	html += '</div>';

	layer.open({
		type: 1,
		title: confStr.testConn,
		area: ['800px', '500px'],
		content: html
	});
}

function escapeHtml(text) {
	if (!text) return "";
	return String(text).replace(/&/g, "&amp;")
	           .replace(/</g, "&lt;")
	           .replace(/>/g, "&gt;")
	           .replace(/"/g, "&quot;")
	           .replace(/'/g, "&#039;");
}

// 還原後端 HtmlUtil.escape 跳脫的六種實體；&amp; 最後取代，只還原一層（與 Vue 的 decodeEntities 相同）
function decodeEntities(text) {
	if (!text) return "";
	return String(text).replace(/&lt;/g, "<")
	           .replace(/&gt;/g, ">")
	           .replace(/&quot;/g, '"')
	           .replace(/&#039;/g, "'")
	           .replace(/&nbsp;/g, "\u00a0")
	           .replace(/&amp;/g, "&");
}

// ── AI 修正（E-383）：右側面板可用且已設定 AI 時，檢查失敗的彈窗多一個按鈕 ──
var AI_FIX_EVENT = 'nwu:ai-conf-fix';
var AI_APPLY_EVENT = 'nwu:ai-conf-apply';

function aiFixAvailable() {
	return window.__nwuAiFixReady === true;
}

function requestAiFix() {
	window.dispatchEvent(new CustomEvent(AI_FIX_EVENT, {
		detail: { json: JSON.stringify(buildJson()), editMode: isEditMode }
	}));
}

/** 把 text 中起始於 line 行最近的那一處 original 換成 replacement；找不到 original 就原樣回傳 */
function replaceAtLine(text, original, replacement, line) {
	if (!original) {
		return text;
	}
	var index = -1;
	var best = -1;
	for (var i = text.indexOf(original); i >= 0; i = text.indexOf(original, i + 1)) {
		var distance = Math.abs(text.substring(0, i).split('\n').length - line);
		if (best < 0 || distance < best) {
			best = distance;
			index = i;
		}
	}
	if (index < 0) {
		return text;
	}
	return text.substring(0, index) + replacement + text.substring(index + original.length);
}

/** 改編輯器（或子檔）裡最接近該行的那一處；有改到回傳 true */
function replaceInPage(detail) {
	var changed = false;
	if (detail.main) {
		var before = cmLeft.getValue();
		var after = replaceAtLine(before, detail.original, detail.replacement, detail.line);
		if (after !== before) {
			cmLeft.setValue(after);
			changed = true;
		}
	} else {
		$("input[name='subName']").each(function(i) {
			if ($(this).val() === detail.file) {
				var area = $("textarea[name='subContent']").eq(i);
				var oldText = area.val();
				var newText = replaceAtLine(oldText, detail.original, detail.replacement, detail.line);
				if (newText !== oldText) {
					area.val(newText);
					changed = true;
				}
			}
		});
	}
	return changed;
}

/** 套用 AI 修正並重新檢查；找不到要改的內容時回傳 false（不改任何東西、不重新檢查） */
function applyAiFix(detail) {
	if (!detail || typeof detail.original !== 'string' || typeof detail.replacement !== 'string') {
		return false;
	}
	if (replaceInPage(detail)) {
		check();
		return true;
	}
	if (detail.writtenBack) {
		// 已寫回資料庫但頁面上找不到原文：重新產生設定再檢查
		loadConf(function() {
			check();
		});
		return true;
	}
	layer.alert(aiStr.applyNotFound);
	return false;
}

window.addEventListener(AI_APPLY_EVENT, function(event) {
	// 右側面板同步讀取 handled，決定顯示「已套用」或錯誤與重試
	var handled = applyAiFix(event.detail);
	if (event.detail && typeof event.detail === 'object') {
		event.detail.handled = handled;
	}
});
