var layer;
var element;
var form;
var laypage;
var laydate;

// 使用layui内部jQuery
var $ = layui.$;
var jQuery = layui.$;

$(function() {

	// layer变量
	layer = layui.layer;
	element = layui.element;
	form = layui.form;
	laypage = layui.laypage;
	// 执行一个laypage实例
	laypage.render({
		elem: 'pageInfo', // 渲染节点
		count: page.count, // 总记录数
		curr: page.curr, // 起始页
		limit: page.limit, // 每页记录数
		layout: ['count', 'prev', 'page', 'next', 'skip', 'limit'],
		// 翻译
		first: pageStr.first,
		last: pageStr.last,
		prev: pageStr.prev,
		next: pageStr.next,
		skipText: [pageStr.skipTextStart, pageStr.skipTextEnd, pageStr.skipTextConfirm],
		countText: [pageStr.countTextStart, pageStr.countTextEnd],
		limitTemplet: function(item) {
			return item + pageStr.limitTemplet;
		},
		// 跳转事件
		jump: function(obj, first) {
			// 首次不执行
			if (!first) {
				// do something
				$("input[name='curr']").val(obj.curr);
				$("input[name='limit']").val(obj.limit);
				$("#searchForm").submit();
			}
		}
	});

	// 日期控件
	layui.use('laydate', function() {
		laydate = layui.laydate;

		// 执行laydate实例
		$(".laydate").each(function() {
			$(this).attr("id", "date_" + guid());
			$(this).attr("readonly", true);

			laydate.render({
				elem: "#" + $(this).attr("id"), // 指定元素
				type: 'date',
				trigger: 'click',
				format: 'yyyy-MM-dd' // 可任意组合
			});
		})
	});

	form.render();

	// 关闭input自动填充 (skip inputs that already declare autocomplete)
	$("input:not([autocomplete])").attr("autocomplete", "off");

	// 菜单选中
	var url = location.pathname + location.search;
	$("a[href='" + ctx + url + "']").parent().addClass("layui-this");


	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/login/getLocalType',
		dataType: 'json',
		success: function(data) {
			if (data.success) {
				$("#localType").text(data.obj);
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});


	// 翻译layui原生字符
	//translateLayui();
})

// 关闭AJAX相应的缓存
$.ajaxSetup({
	cache: false
});

// CSRF token（E-161）：登入後伺服器放在 NWUI_CSRF cookie，後台的非 GET 請求都要帶上
function csrfToken() {
	var match = document.cookie.match(/(?:^|;\s*)NWUI_CSRF=([^;]*)/);
	return match ? decodeURIComponent(match[1]) : '';
}

function isSameOrigin(url) {
	try {
		return new URL(url, location.href).origin === location.origin;
	} catch (e) {
		return false;
	}
}

// 同源的非 GET AJAX（含 layui 表格、上傳、zTree）自動帶 X-CSRF-Token header
$.ajaxPrefilter(function(options, originalOptions, jqXHR) {
	if (!/^(GET|HEAD)$/i.test(options.type) && isSameOrigin(options.url)) {
		jqXHR.setRequestHeader('X-CSRF-Token', csrfToken());
	}
});

// 以 POST 送往同源的表單（分頁／搜尋、匯入）補上 _csrf 欄位
function addCsrfField(form) {
	if (String(form.method).toLowerCase() !== 'post' || !isSameOrigin(form.action)) {
		return;
	}
	var field = form.querySelector('input[name="_csrf"]');
	if (!field) {
		field = document.createElement('input');
		field.type = 'hidden';
		field.name = '_csrf';
		form.appendChild(field);
	}
	field.value = csrfToken();
}

$(document).on('submit', 'form', function() {
	addCsrfField(this);
});

$(function() {
	$('form').each(function() {
		addCsrfField(this);
	});
});


function gohref(url) {
	location.href = url;

}

// 退出登录
function loginOut() {
	if (confirm(baseStr.exit)) {
		window.localStorage.removeItem("autoKey");
		window.localStorage.removeItem("time");
		location.href = ctx + "/adminPage/login/loginOut";
	}
}

// 日期格式化
Date.prototype.format = function(format) {
	var date = {
		"M+": this.getMonth() + 1,
		"d+": this.getDate(),
		"H+": this.getHours(),
		"m+": this.getMinutes(),
		"s+": this.getSeconds(),
		"q+": Math.floor((this.getMonth() + 3) / 3),
		"S+": this.getMilliseconds()
	};
	if (/(y+)/i.test(format)) {
		format = format.replace(RegExp.$1, (this.getFullYear() + '')
			.substr(4 - RegExp.$1.length));
	}
	for (var k in date) {
		if (new RegExp("(" + k + ")").test(format)) {
			format = format.replace(RegExp.$1, RegExp.$1.length == 1 ? date[k]
				: ("00" + date[k]).substr(("" + date[k]).length));
		}
	}
	return format;
}

function formatDate(now) {
	if (now == null || now == '') {
		return "";
	}

	return new Date(now).format("yyyy-MM-dd HH:mm:ss");
}

// 查看图片
function seePic(url) {
	window.open(url);
}

// 生成uuid
function S4() {
	return (((1 + Math.random()) * 0x10000) | 0).toString(16).substring(1);
}
function guid() {
	return (S4() + S4() + "-" + S4() + "-" + S4() + "-" + S4() + "-" + S4()
		+ S4() + S4());
}

// 时间字符串转时间戳
function strToTime(str) {
	var str = str.replace(/-/g, '/');
	var timestamp = new Date(str).getTime();

	return timestamp
}

// 获取url参数
function getQueryString(name) {
	var reg = new RegExp("(^|&)" + name + "=([^&]*)(&|$)", "i");
	var r = window.location.search.substr(1).match(reg);
	if (r != null)
		return unescape(r[2]);
	return null;
}

// 下载文件
function downloadFile(url, name) {
	window.open(ctx + "/downloadFile?url=" + encodeURIComponent(url) + "&name="
		+ encodeURIComponent(name));
}

// 四個欄位以文字填入彈窗，自動更新按鈕以事件綁定傳入 url
function showUpdate(version, url, docker, update) {
	var str = `
		<div style="font-size: 16px; font-weight: bolder;">${commonStr.newVersion} <span data-update-field="version"></span></div>
		<div>${baseStr.updateContent}: <span data-update-field="update"></span></div>
		<div>${baseStr.jar}: <span class='green' data-update-field="url"></span></div>
		<div>${baseStr.docker}: <span class='green' data-update-field="docker"></span></div>
		<div>&nbsp;</div>
		<div>
			<button type="button" class="layui-btn layui-btn-sm" data-update-action="auto">${baseStr.click}</button>
		</div>
	`;
	var fields = { version: version, update: update, url: url, docker: docker };

	layer.open({
		type: 0,
		title: commonStr.update,
		btn: [commonStr.close],
		yes: function(index, layero) {
			layer.closeAll();
		},
		area: ['600px', '400px'],
		content: str,
		success: function(layero) {
			$(layero).find('[data-update-field]').each(function() {
				var value = fields[$(this).attr('data-update-field')];
				$(this).text(value == null ? '' : String(value));
			});
			$(layero).find('[data-update-action="auto"]').on('click', function() {
				autoUpdate(url);
			});
		}
	});

}

// form转json
function form2JsonString(formId) {
	var paramArray = $('#' + formId).serializeArray();
	/* 请求参数转json对象 */
	var jsonObj = {};
	$(paramArray).each(function() {
		jsonObj[this.name] = this.value;
	});
	return JSON.stringify(jsonObj);

}

var loaded;
function autoUpdate(url) {
	if (confirm(baseStr.confirmUpdate)) {
		loaded = layer.load();
		$.ajax({
			type: 'POST',
			url: ctx + '/adminPage/main/autoUpdate',
			data: {
				url: url
			},
			dataType: 'json',
			success: function(data) {
				if (!data.success) {
					layer.close(loaded);
					layer.alert(data.msg);
					return;
				}

				setTimeout(function() {
					layer.close(loaded);
					layer.alert(baseStr.updateOver);
				}, 10000)


			},
			error: function() {
				setTimeout(function() {
					layer.close(loaded);
					layer.alert(baseStr.updateOver);
				}, 10000)
			}
		});
	}

}



function setParamOrder(id, seq) {
	if (seq == -1) {
		// 前移
		var prev = $("#" + id).prev();
		$("#" + id).after(prev);
	} else {
		// 后移
		var next = $("#" + id).next();
		$("#" + id).before(next);
	}
}

// 显示载入框
var loadIndex;
function showLoad() {
	loadIndex = layer.load();
}
function closeLoad() {
	layer.close(loadIndex);
}

// 显示使用流程
function showHelp() {

	var src = ctx + "/img/向导.png";
	var width = document.body.clientWidth - 100;
	var height = width / 2.5;

	var imgHtml = `<img src='${src}' style="width: ${width}px;height: ${height}px;" />`;
	//弹出层
	layer.open({
		type: 1,
		offset: 'auto',
		area: [width + 'px', height + 'px'],
		title: false,
		content: imgHtml, //捕获的元素，注意：最好该指定的元素要存放在body最外层，否则可能被其它的相对元素所影响  
		cancel: function() {
			//layer.msg('捕获就是从页面已经存在的元素上，包裹layer的结构', { time: 5000, icon: 6 });  
		}
	});
}


function translateLayui() {
	$.ajax({
		type: 'POST',
		url: ctx + '/adminPage/login/getLayuiWord',
		data: {
			lang: $("#lang").val()
		},
		dataType: 'json',
		success: function(data) {
			if (data.success && data.obj != null) {
				var map = data.obj;

				translateLayuiWord("layui-laypage-count", map);
				translateLayuiWord("layui-laypage-prev", map);
				translateLayuiWord("layui-laypage-next", map);
				translateLayuiWord("layui-laypage-skip", map);
				translateLayuiWordAll("layui-laypage-limits", map);

				form.render();
			}
		},
		error: function() {
			layer.alert(commonStr.errorInfo);
		}
	});

}

/**
 * 取得 main content area (.layui-body) 的位置與尺寸,用於對齊主編輯 modal。
 * 主編輯 modal(server / http / stream / upstream 等)應該完全等同 main content area,
 * 避免 fixed pixel 在不同 viewport 跑出邊界(舊版常見 1346px / 1200px 在 1280 viewport 跑出畫面)。
 *
 * 回傳值可直接用於 layer.open 的 area 與 offset:
 *   var a = getMainArea();
 *   layer.open({ area: [a.w, a.h], offset: a.offset, ... });
 *
 * @returns {{ w: string, h: string, offset: [string, string] }}
 */
function getMainArea() {
	var bodyEl = document.querySelector('.layui-body');
	if (!bodyEl) {
		// fallback: 沒抓到就用 84% × calc(100% - 60px)(對應 1080/1280 比例)
		return { w: '84%', h: 'calc(100% - 60px)', offset: ['60px', '200px'] };
	}
	var r = bodyEl.getBoundingClientRect();
	// 頁面整體捲動時 .layui-body 的 top 會變成負值；彈窗是 fixed，需夾在可視範圍內（header 下方）
	var headerEl = document.querySelector('.layui-header');
	var minTop = headerEl ? headerEl.getBoundingClientRect().bottom : 0;
	var top = Math.max(r.top, minTop);
	var height = Math.min(r.bottom, window.innerHeight) - top;
	if (height <= 0) {
		height = window.innerHeight - top;
	}
	return {
		w: r.width + 'px',
		h: height + 'px',
		offset: [top + 'px', r.left + 'px']
	};
}
