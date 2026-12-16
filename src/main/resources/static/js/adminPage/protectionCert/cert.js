var certNS = {};
(function(ns) {

	// === Init event handlers ===
	$(function() {
		form.on('switch(autoRenew)', function(data) {
			$.ajax({
				type: 'POST',
				url: ctx + '/adminPage/cert/setAutoRenew',
				data: {
					id: data.value,
					autoRenew: data.elem.checked ? 1 : 0
				},
				dataType: 'json',
				success: function(data) {
					if (data.success) {
						//location.reload();
					} else {
						layer.msg(data.msg);
					}
				},
				error: function() {
					layer.alert(commonStr.errorInfo);
				}
			});
		});

		layui.use('upload', function() {
			var upload = layui.upload;
			upload.render({
				elem: '#pemBtn',
				url: ctx + '/adminPage/main/upload',
				accept: 'file',
				done: function(res) {
					if (res.success) {
						$("#pem").val(res.obj);
						var path = res.obj.split('/');
						$("#pemPath").html(path[path.length - 1]);
					}
				},
				error: function() {
				}
			});

			upload.render({
				elem: '#keyBtn',
				url: ctx + '/adminPage/main/upload',
				accept: 'file',
				done: function(res) {
					if (res.success) {
						$("#key").val(res.obj);
						var path = res.obj.split('/');
						$("#keyPath").html(path[path.length - 1]);
					}
				},
				error: function() {
				}
			});
		});

		layui.use('laydate', function() {
			layui.laydate.render({
				elem: '#makeTime, #endTime',
				type: 'datetime',
				format: 'yyyy-MM-dd HH:mm:ss'
			});
		});

		form.on('select(dnsType)', function(data) {
			checkDnsType(data.value);
		});

		form.on('select(type)', function(data) {
			checkType(data.value);
		});

		form.on('checkbox(certCheckAll)', function(data) {
			if (data.elem.checked) {
				$("input[name='certIds']").prop("checked", true);
			} else {
				$("input[name='certIds']").prop("checked", false);
			}
			form.render();
		});
	});

	// E-606：金鑰輸入框只顯示「是否已設定」旗標，不再顯示明文；空白代表保留原值。
	var secretFieldIds = {
		aliKey: 'aliKey', aliSecret: 'aliSecret', dpId: 'dpId', dpKey: 'dpKey',
		tencentSecretId: 'tencentSecretId', tencentSecretKey: 'tencentSecretKey',
		cfEmail: 'cfEmail', cfKey: 'cfKey', cfToken: 'cft', gdKey: 'gdKey', gdSecret: 'gdSecret',
		hwUsername: 'hwUsername', hwPassword: 'hwPassword', hwDomainName: 'hwDomainName',
		awsAccessKeyId: 'awsAccessKeyId', awsSecretAccessKey: 'awsSecretAccessKey',
		ipv64Token: 'ipv64Token'
	};
	var originalPlaceholder = {
		hwUsername: 'hw_xxxxxxxxxxxxxxx_xx',
		hwDomainName: 'hw_xxxxxxxxxxxxxxx_xx'
	};
	var secretSetFlags = {};

	function resetSecretFields() {
		for (var field in secretFieldIds) {
			secretSetFlags[field] = false;
			$('#' + secretFieldIds[field]).val('').attr('placeholder', originalPlaceholder[field] || '');
		}
	}

	function applySecretSetFlags(cert) {
		for (var field in secretFieldIds) {
			var set = cert[field + 'Set'] === true;
			secretSetFlags[field] = set;
			$('#' + secretFieldIds[field]).attr('placeholder', set ? certStr.secretSet : (originalPlaceholder[field] || ''));
		}
	}

	function missingSecret(field) {
		return $('#' + secretFieldIds[field]).val() === '' && !secretSetFlags[field];
	}

	function search() {
		$("input[name='curr']").val(1);
		$("#certSearchForm").submit();
	}

	function checkDnsType(value) {
		$("#ali").hide();
		$("#dp").hide();
		$("#tencent").hide();
		$("#aws").hide();
		$("#cf").hide();
		$("#cfToken").hide();
		$("#gd").hide();
		$("#hw").hide();
		$("#ipv64").hide();

		$("#" + value).show();
	}

	function checkType(value) {
		$("#type0").hide();
		$("#type1").hide();
		$("#encryptionDiv").hide();

		if (value == 0) {
			$("#type0").show();
			$("#encryptionDiv").show();
		}
		if (value == 1) {
			$("#type1").show();
		}
		if (value == 2) {
			$("#encryptionDiv").show();
		}
	}

	function add() {
		$("#certHidId").val("");
		$("#domain").val("");
		$("#type option:first").prop("selected", true);
		$("#dnsType option:first").prop("selected", true);
		$("#encryption option:first").prop("selected", true);

		resetSecretFields();
		$("#certCloneFrom").val("");
		$("#cfAccountId").val("");
		$("#cfZoneId").val("");

		$("#pem").val("");
		$("#key").val("");
		$("#pemPath").html("");
		$("#keyPath").html("");

		$("#domain").attr("disabled", false);
		$("#domain").removeClass("disabled");
		$("#type").attr("disabled", false);
		$("#encryption").attr("disabled", false);
		$("#encryption").removeClass("disabled");

		$("#makeTime").val("");
		$("#endTime").val("");

		checkType(2);
		checkDnsType('ali');

		form.render();
		showWindow(certStr.add);
	}

	function edit(id, clone) {
		$("#certHidId").val(id);

		$.ajax({
			type: 'GET',
			url: ctx + '/adminPage/cert/detail',
			dataType: 'json',
			data: {
				id: id
			},
			success: function(data) {
				if (data.success) {

					var cert = data.obj;

					$("#certCloneFrom").val(clone ? id : "");

					$("#domain").val(cert.domain);
					$("#type").val(cert.type);
					$("#dnsType").val(cert.dnsType != null ? cert.dnsType : 'ali');
					$("#encryption").val(cert.encryption != null ? cert.encryption : 'RSA');

					resetSecretFields();
					applySecretSetFlags(cert);
					$("#cfAccountId").val(cert.cfAccountId);
					$("#cfZoneId").val(cert.cfZoneId);

					if (!clone) {
						$("#domain").attr("disabled", true);
						$("#domain").addClass("disabled");

						if (cert.pem != null && cert.pem != '' && cert.key != null && cert.key != '') {
							$("#type").attr("disabled", true);
							$("#encryption").attr("disabled", true);
							$("#encryption").addClass("disabled");
						} else {
							$("#type").attr("disabled", false);
							$("#encryption").attr("disabled", false);
							$("#encryption").removeClass("disabled");
						}

						$("#certHidId").val(cert.id);
						$("#pem").val(cert.pem);
						$("#key").val(cert.key);
						var path = cert.pem.split('/');
						$("#pemPath").html(path[path.length - 1]);
						path = cert.key.split('/');
						$("#keyPath").html(path[path.length - 1]);

						if (cert.makeTime != null) {
							$("#makeTime").val(layui.util.toDateString(cert.makeTime, 'yyyy-MM-dd HH:mm:ss'));
						}
						if (cert.endTime != null) {
							$("#endTime").val(layui.util.toDateString(cert.endTime, 'yyyy-MM-dd HH:mm:ss'));
						}
					} else {
						$("#domain").attr("disabled", false);
						$("#domain").removeClass("disabled");
						$("#encryption").attr("disabled", false);
						$("#encryption").removeClass("disabled");
						$("#type").attr("disabled", false);

						$("#certHidId").val("");
						$("#pem").val("");
						$("#key").val("");
						$("#pemPath").html("");
						$("#keyPath").html("");
						$("#makeTime").val("");
						$("#endTime").val("");
					}

					checkType(cert.type);
					checkDnsType(cert.dnsType != null ? cert.dnsType : 'ali');

					form.render();
					showWindow(certStr.edit);

				} else {
					layer.msg(data.msg);
				}
			},
			error: function() {
				layer.alert(commonStr.errorInfo);
			}
		});
	}

	function showWindow(title) {
		layer.open({
			type: 1,
			title: title,
			area: ['1000px', '630px'],
			content: $('#certWindowDiv')
		});
	}

	function addOver() {
		if ($("#domain").val() == "") {
			layer.msg(certStr.error1);
			return;
		}

		if ($("#type").val() == 0) {
			if ($("#dnsType").val() == 'ali') {
				if (missingSecret('aliKey') || missingSecret('aliSecret')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}
			if ($("#dnsType").val() == 'dp') {
				if (missingSecret('dpId') || missingSecret('dpKey')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}
			if ($("#dnsType").val() == 'cf') {
				if (missingSecret('cfEmail') || missingSecret('cfKey')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}

			if ($("#dnsType").val() == 'cfToken') {
				if (missingSecret('cfToken')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}

			if ($("#dnsType").val() == 'gd') {
				if (missingSecret('gdKey') || missingSecret('gdSecret')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}
			if ($("#dnsType").val() == 'hw') {
				if (missingSecret('hwUsername') || missingSecret('hwPassword') || missingSecret('hwDomainName')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}
			if ($("#dnsType").val() == 'aws') {
				if (missingSecret('awsAccessKeyId') || missingSecret('awsSecretAccessKey')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}
			if ($("#dnsType").val() == 'ipv64') {
				if (missingSecret('ipv64Token')) {
					layer.msg(commonStr.IncompleteEntry);
					return;
				}
			}
		}

		if ($("#type").val() == 1 && $("#pem").val() == $("#key").val()) {
			layer.msg(certStr.error5);
			return;
		}

		// Convert time fields to timestamps
		if ($("#makeTime").val() !== '') {
			$("#makeTime").val(new Date($("#makeTime").val()).getTime());
		}
		if ($("#endTime").val() !== '') {
			$("#endTime").val(new Date($("#endTime").val()).getTime());
		}

		$.ajax({
			type: 'POST',
			url: ctx + '/adminPage/cert/addOver',
			data: $('#certAddForm').serialize(),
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
				url: ctx + '/adminPage/cert/del',
				data: {
					id: id
				},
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
	}

	function delMany() {
		if (confirm(commonStr.confirmDel)) {
			var ids = [];

			$("input[name='certIds']").each(function() {
				if ($(this).prop("checked")) {
					ids.push($(this).val());
				}
			});

			if (ids.length == 0) {
				layer.msg(commonStr.unselected);
				return;
			}

			$.ajax({
				type: 'POST',
				url: ctx + '/adminPage/cert/del',
				data: {
					id: ids.join(",")
				},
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
	}

	function issue(id) {
		if (confirm(certStr.confirm1)) {
			showLoad();
			$.ajax({
				type: 'POST',
				url: ctx + '/adminPage/cert/apply',
				data: {
					id: id,
					type: "issue"
				},
				dataType: 'json',
				success: function(data) {
					closeLoad();
					if (data.success) {
						layer.alert(certStr.applySuccess, function(index) {
							layer.close(index);
							location.reload();
						});
					} else {
						layer.open({
							type: 0,
							area: ['810px', '400px'],
							content: data.msg
						});
					}
				},
				error: function() {
					closeLoad();
					layer.alert(commonStr.errorInfo);
				}
			});
		}
	}

	function renew(id) {
		if (confirm(certStr.confirm2)) {
			showLoad();
			$.ajax({
				type: 'POST',
				url: ctx + '/adminPage/cert/apply',
				data: {
					id: id,
					type: "renew"
				},
				dataType: 'json',
				success: function(data) {
					closeLoad();
					if (data.success) {
						layer.alert(certStr.renewSuccess, function(index) {
							layer.close(index);
							location.reload();
						});
					} else {
						layer.open({
							type: 0,
							area: ['810px', '400px'],
							content: data.msg
						});
					}
				},
				error: function() {
					closeLoad();
					layer.alert(commonStr.errorInfo);
				}
			});
		}
	}

	function selectPem() {
		rootSelect.selectOne(function(rs) {
			$("#pem").val(rs);
			$("#pemPath").html(rs);
		});
	}

	function selectKey() {
		rootSelect.selectOne(function(rs) {
			$("#key").val(rs);
			$("#keyPath").html(rs);
		});
	}

	function download(id) {
		window.open(ctx + "/adminPage/cert/download?id=" + id);
	}

	function clone(id) {
		if (confirm(serverStr.confirmClone)) {
			edit(id, true);
		}
	}

	function getTxtValue(id) {
		if (confirm(certStr.hostRecords)) {
			showLoad();
			$.ajax({
				type: 'POST',
				url: ctx + '/adminPage/cert/getTxtValue',
				data: {
					id: id
				},
				dataType: 'json',
				success: function(data) {
					closeLoad();
					if (data.success) {
						var html = '';

						for (var i = 0; i < data.obj.length; i++) {
							var map = data.obj[i];
							html += '<tr>'
								+ '<td>' + map.domain + '</td>'
								+ '<td>' + map.type + '</td>'
								+ '<td>' + map.value + '</td>'
								+ '</tr>';
						}

						$("#certNotice").html(html);

						layer.open({
							type: 1,
							title: certStr.hostRecords,
							area: ['900px', '400px'],
							content: $('#certTxtDiv')
						});
					} else {
						layer.alert(data.msg);
					}
				},
				error: function() {
					layer.closeAll();
					layer.alert(commonStr.errorInfo);
				}
			});
		}
	}

	// === Expose public API ===
	ns.search = search;
	ns.checkDnsType = checkDnsType;
	ns.checkType = checkType;
	ns.add = add;
	ns.edit = edit;
	ns.showWindow = showWindow;
	ns.addOver = addOver;
	ns.del = del;
	ns.delMany = delMany;
	ns.issue = issue;
	ns.renew = renew;
	ns.selectPem = selectPem;
	ns.selectKey = selectKey;
	ns.download = download;
	ns.clone = clone;
	ns.getTxtValue = getTxtValue;

})(certNS);
