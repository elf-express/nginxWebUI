$(function() {
	form.on('checkbox(checkAll)', function(data) {
		if (data.elem.checked) {
			$("input[name='ids']").prop("checked", true)
		} else {
			$("input[name='ids']").prop("checked", false)
		}

		form.render();
	});

	// ── 模組依賴 ──
	// key 依賴 value（value 必須先載入）
	var MODULE_DEPS = {
		'ngx_stream_geoip2_module.so': 'ngx_stream_module.so',
		'ngx_http_lua_module.so': 'ndk_http_module.so'
	};

	// 反向對應：value → [依賴它的 key]
	var MODULE_DEPENDENTS = {};
	for (var dep in MODULE_DEPS) {
		var parent = MODULE_DEPS[dep];
		if (!MODULE_DEPENDENTS[parent]) {
			MODULE_DEPENDENTS[parent] = [];
		}
		MODULE_DEPENDENTS[parent].push(dep);
	}

	// 送出一筆切換。訊息都在這裡顯示；onFail 只管把畫面復原
	function sendModuleToggle(id, enable, onSuccess, onFail) {
		$.ajax({
			type: 'POST',
			url: ctx + '/adminPage/basic/setModuleEnable',
			data: { id: id, enable: enable ? 1 : 0 },
			dataType: 'json',
			success: function(data) {
				if (data.success) {
					onSuccess();
				} else {
					layer.msg(data.msg);
					onFail();
				}
			},
			error: function() {
				layer.alert(commonStr.errorInfo);
				onFail();
			}
		});
	}

	function setModuleSwitch(elem, enable) {
		elem.checked = enable;
		form.render('checkbox');
	}

	// 逐一切換相依的模組：前一筆成功才送下一筆，成功後才改它的開關；失敗就停，前面成功的保留
	function toggleRelated(names, enable, notice) {
		if (names.length == 0) {
			return;
		}
		var name = names[0];
		var next = function() {
			toggleRelated(names.slice(1), enable, notice);
		};
		var checkbox = $("input[name='moduleEnable'][data-name='" + name + "']");
		if (checkbox.length == 0 || checkbox[0].checked == enable) {
			next();
			return;
		}
		sendModuleToggle(checkbox.val(), enable, function() {
			setModuleSwitch(checkbox[0], enable);
			layer.msg(notice.replace('{0}', name));
			next();
		}, function() {
			// 還沒成功之前沒有動過它的開關，不用復原
		});
	}

	form.on('switch(moduleEnable)', function(data) {
		var elem = data.elem;
		var moduleName = $(elem).data('name');
		var enabling = elem.checked;

		// 先送出本身的切換，成功才處理相依的模組
		sendModuleToggle(elem.value, enabling, function() {
			if (enabling) {
				// 啟用時：自動啟用依賴模組
				var depName = MODULE_DEPS[moduleName];
				toggleRelated(depName ? [depName] : [], true, moduleStr.depAutoEnabled);
			} else {
				// 停用時：自動停用相依模組
				toggleRelated(MODULE_DEPENDENTS[moduleName] || [], false, moduleStr.depAutoDisabled);
			}
		}, function() {
			setModuleSwitch(elem, !enabling);
		});
	});
})

function search() {
	$("input[name='curr']").val(1);
	$("#searchForm").submit();
}

function add() {
	$("#id").val(""); 
	$("#name").val(""); 
	$("#value").val(""); 
	
	showWindow(basicStr.add);
}


function showWindow(title){
	layer.open({
		type : 1,
		title : title,
		area : [ '600px', '400px' ], // 宽高
		content : $('#windowDiv')
	});
}

function addOver() {
	if ($("#name").val() == "") {
		layer.msg(basicStr.nameNotice);
		return;
	}
	if ($("#value").val() == "") {
		layer.msg(basicStr.valueNotice);
		return;
	}
	
	
	$.ajax({
		type : 'POST',
		url : ctx + '/adminPage/basic/addOver',
		data : $('#addForm').serialize(),
		dataType : 'json',
		success : function(data) {
			if (data.success) {
				location.reload();
			} else {
				layer.msg(data.msg);
			}
		},
		error : function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

function edit(id) {
	$("#id").val(id); 
	
	$.ajax({
		type : 'GET',
		url : ctx + '/adminPage/basic/detail',
		dataType : 'json',
		data : {
			id : id
		},
		success : function(data) {
			if (data.success) {
				var http = data.obj;
				$("#id").val(http.id); 
				$("#value").val(http.value); 
				$("#name").val(http.name);
				
				form.render();
				showWindow(basicStr.edit);
			}else{
				layer.msg(data.msg);
			}
		},
		error : function() {
			layer.alert(commonStr.errorInfo);
		}
	});
}

function del(id){
	if(confirm(commonStr.confirmDel)){
		$.ajax({
			type : 'POST',
			url : ctx + '/adminPage/basic/del',
			data : {
				id : id
			},
			dataType : 'json',
			success : function(data) {
				if (data.success) {
					location.reload();
				}else{
					layer.msg(data.msg)
				}
			},
			error : function() {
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
			url : ctx + '/adminPage/basic/del',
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


function setOrder(id, count){
	showLoad();
	$.ajax({
		type : 'POST',
		url : ctx + '/adminPage/basic/setOrder',
		data : {
			id : id,
			count : count
		},
		dataType : 'json',
		success : function(data) {
			closeLoad();
			if (data.success) {
				location.reload();
			}else{
				layer.msg(data.msg)
			}
		},
		error : function() {
			closeLoad();
			layer.alert(commonStr.errorInfo);
		}
	});
}
