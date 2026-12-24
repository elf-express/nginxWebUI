var parentId;


$(function() {
	// 加载组件
	layui.config({
		base: ctx + '/lib/layui/exts/xmSelect/'
	}).extend({
		xmSelect: 'xm-select'
	}).use(['xmSelect'], function() {
		var xmSelect = layui.xmSelect;

		$.ajax({
			type: 'GET',
			url: ctx + '/adminPage/admin/getGroupTree',
			success: function(data) {
				if (data) {
					// 渲染多选
					parentId = xmSelect.render({
						el: '#parentId',
						name: 'parentId',
						// 显示为text模式
						model: { label: { type: 'text' } },
						// 单选模式
						radio: false,
						// 选中关闭
						clickClose: false,
						// 树
						tree: {
							show: true,
							// 严格模式
							strict: true,
							// 默认展开节点
							expandedKeys: true,
							// 极简模式
							simple: true
						},
						data: data.obj
					})
				} else {
					layer.msg(data.msg);
				}
			},
			error: function() {
				layer.alert(commonStr.errorInfo);
			}
		});
	})


	form.on('select(type)', function(data) {
		if (data.value == 0) {
			$("#remoteTree").hide();
		} else {
			$("#remoteTree").show();
		}
	});

	loadAiSetting();

})


function search() {
	$("input[name='curr']").val(1);
	$("#searchForm").submit();
}

function add() {
	$("#id").val("");
	$("#name").val("");
	//$("#pass").val(""); 
	//$("#auth").val("false"); 
	$("#api").val("false");
	$("#type option:first").prop("checked", true);
	$("#remoteTree").hide();

	parentId.setValue([""]);

	form.render();

	showWindow(adminStr.add);
}


function showWindow(title) {
	layer.open({
		type: 1,
		title: title,
		area : [ '450px', '400px' ], // 宽高
		content: $('#windowDiv')
	});
}

function addOver() {
	if ($("#name").val() == '') {
		layer.msg(loginStr.error1);
		return;
	}

	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/addOver',
		data: $('#addForm').serialize(),
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				location.reload();
			} else {
				layer.msg(data.msg);
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

function edit(id) {
	$("#id").val(id);

	$.ajax({
		type: 'GET',
		url: ctx + '/adminPage/admin/detail',
		dataType: 'json',
		data: {
			id: id
		},
		success: function(data) {
			if (data.success) {
				var admin = data.obj.admin;
				$("#id").val(admin.id);
				//$("#pass").val(admin.pass); 
				$("#name").val(admin.name);
				//$("#auth").val(admin.auth + "");
				$("#api").val(admin.api + "");
				$("#type").val(admin.type);
				parentId.setValue(data.obj.groupIds);
				if (admin.type == 0) {
					$("#remoteTree").hide();
				} else {
					$("#remoteTree").show();
				}

				form.render();
				showWindow(commonStr.edit);
			} else {
				layer.msg(data.msg);
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}


function changePass(id) {
	$("#idPass").val(id);

	$.ajax({
		type: 'GET',
		url: ctx + '/adminPage/admin/detail',
		dataType: 'json',
		data: {
			id: id
		},
		success: function(data) {
			if (data.success) {
				var admin = data.obj.admin;
				$("#pass").val('');
				$("#adminName").text(admin.name);
				$("#auth").val(admin.auth + "");

				form.render();
				
				layer.open({
					type: 1,
					title: commonStr.editPass,
					area : [ '450px', '400px' ], // 宽高
					content: $('#passDiv')
				});
			} else {
				layer.msg(data.msg);
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

function changePassOver() {
	//if ($("#pass").val() == '') {
	//	layer.msg(loginStr.error2);
	//	return;
	//}

	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/changePassOver',
		data: $('#passForm').serialize(),
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				location.reload();
			} else {
				layer.msg(data.msg);
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}


function del(id) {
	if (confirm(commonStr.confirmDel)) {
		$.ajax({
			type: 'POST',
			url: ctx + '/adminPage/admin/del',
			data: {
				id: id
			},
			dataType: 'json',
			success: function(data) {
				if (data.success) {
					location.reload();
				} else {
					layer.msg(data.msg)
				}
			},
			error: function() {
				layer.alert(commonStr.errorInfo);
			}
		});
	}
}



function delMany() {
	if (confirm(commonStr.confirmDel)) {
		var ids = [];

		$("input[name='ids']").each(function() {
			if ($(this).prop("checked")) {
				ids.push($(this).val());
			}
		})

		if (ids.length == 0) {
			layer.msg(commonStr.unselected);
			return;
		}

		$.ajax({
			type: 'POST',
			url : ctx + '/adminPage/admin/del',
			data: {
				id: ids.join(",")
			},
			dataType: 'json',
			success: function(data) {
				if (data.success) {
					location.reload();
				} else {
					layer.msg(data.msg)
				}
			},
			error: function() {
				layer.alert("请求失败，请刷新重试");
			}
		});
	}
}


function downApk() {
	layer.open({
		type: 1,
		title: adminStr.downApk,
		area: ['600px', '350px'], // 宽高
		content: $('#downDiv')
	});
}

function readme() {
	window.open(ctx + "/img/readme.pdf");
}

// 每次開二維碼加 1；回應時不是最新一次就丟掉，避免逆序到達的舊回應覆寫畫面
var qrSeq = 0;

function qr(id) {
	var seq = ++qrSeq;
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/totpSecret',
		data: {
			id: id
		},
		dataType: 'json',
		success: function(data) {
			if (seq !== qrSeq) {
				return;
			}
			if (data.success) {
				// 先給尺寸：layer 開啟當下就置中，圖片還沒載入時高度是 0，會整個往下偏
				$("#qrImg").attr({ width: 300, height: 300, src: data.obj.qr });
				$("#qrKey").text(data.obj.key);
				layer.open({
					type: 1,
					title: adminStr.qr,
					area: '350px', // 只給寬度，高度依內容自動
					content: $('#qrDiv'),
					end: function() {
						$("#qrImg").attr("src", "");
						$("#qrKey").text("");
					}
				});
			} else {
				layer.msg(data.msg);
			}
		},
		error: function() {
			if (seq === qrSeq) {
				layer.alert(commonStr.errorInfo);
			}
		}
	});
}

function test(id) {
	$("#totpId").val(id);

	codeIndex = layer.open({
		type: 1,
		title: loginStr.googleAuth,
		area: ['400px', '200px'], // 宽高
		content: $('#codeDiv')
	});
}

function testOver() {
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/testAuth',
		data: {
			id: $("#totpId").val(),
			code: $("#codeInput").val()
		},
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				if (data.obj) {
					layer.msg(adminStr.testSuccess);
				} else {
					layer.msg(adminStr.testFail);
				}

			} else {
				layer.msg(data.msg)
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

// ────── 品牌 Logo 上傳 ──────
function uploadLogo() {
	var input = document.getElementById('logoFile');
	if (!input.files || input.files.length === 0) {
		layer.msg(adminStr.brandLogoSelectFirst || '請先選擇檔案');
		return;
	}
	var f = input.files[0];
	if (f.size > 200 * 1024) {
		layer.msg('檔案不可超過 200 KB');
		return;
	}
	var fd = new FormData();
	fd.append('file', f);
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/uploadLogo',
		data: fd,
		processData: false,
		contentType: false,
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				layer.msg(commonStr.success || '上傳成功', { time: 1000 });
				setTimeout(function() { location.reload(); }, 800);
			} else {
				layer.msg(data.msg);
			}
		},
		error: function() { layer.alert(commonStr.errorInfo); }
	});
}

function resetLogo() {
	layer.confirm(commonStr.confirmDel || '確定恢復預設？', function(idx) {
		$.post(ctx + '/adminPage/admin/resetLogo', {}, function(data) {
			layer.close(idx);
			if (data.success) {
				layer.msg(commonStr.success || '已恢復', { time: 1000 });
				setTimeout(function() { location.reload(); }, 800);
			} else {
				layer.msg(data.msg);
			}
		});
	});
}

/*
function permission(id) {


}
*/


// ── AI 設定（E-383）：金鑰只回有沒有設定，留空存檔代表不變 ──
function aiText(value) {
	return $('<div>').text(value == null ? '' : String(value)).html();
}

function loadAiSetting() {
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/getAiSetting',
		dataType: 'json',
		success: function(data) {
			if (!data.success) {
				aiLoadFailed(data.msg);
				return;
			}
			$("#aiSettingBox button").prop('disabled', false);
			var s = data.obj;
			$("#aiBaseUrl").val(s.baseUrl || '');
			$("#aiModel").val(s.model || '');
			$("#aiTimeout").val(s.timeoutSeconds);
			$("#aiApiKey").val('');
			$("#aiClearKey").prop('checked', false);
			$("#aiApiKeyState").text(s.hasApiKey ? aiStr.apiKeySet : aiStr.apiKeyUnset);
		},
		error: function() {
			aiLoadFailed();
		}
	});
}

// 載入失敗：停用存檔與測試並顯示錯誤
function aiLoadFailed(msg) {
	$("#aiSettingBox button").prop('disabled', true);
	layer.alert(msg ? aiText(msg) : commonStr.errorInfo);
}

function saveAiSetting() {
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/updateAiSetting',
		data: {
			baseUrl: $("#aiBaseUrl").val(),
			model: $("#aiModel").val(),
			apiKey: $("#aiApiKey").val(),
			timeoutSeconds: $("#aiTimeout").val(),
			clearApiKey: $("#aiClearKey").prop('checked')
		},
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				layer.msg(aiStr.saved);
				loadAiSetting();
			} else {
				layer.alert(aiText(data.msg));
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

function testAi() {
	showLoad();
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/admin/testAi',
		dataType: 'json',
		success: function(data) {
			closeLoad();
			layer.alert(data.success ? aiStr.testOk.replace('{0}', function() { return aiText(data.obj); }) : aiText(data.msg));
		},
		error: function() {
			closeLoad();
			layer.alert(commonStr.errorInfo);
		}
	});
}
