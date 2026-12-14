package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;
import org.noear.solon.core.handle.UploadedFile;

import com.cym.config.HomeConfig;
import com.cym.model.Admin;
import com.cym.service.AdminService;
import com.cym.service.SettingService;
import com.cym.sqlhelper.bean.Page;
import com.cym.testsupport.FakeContext;
import com.cym.testsupport.InMemorySqlHelper;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;
import com.cym.utils.PropertiesUtils;

import cn.hutool.core.util.ReflectUtil;

class AdminControllerTest {
	private final AdminController controller = new AdminController();
	private final SettingService settings = new SettingService();
	private final MessageUtils messages = new MessageUtils();
	@TempDir Path directory;

	@BeforeEach
	void setUp() {
		ReflectUtil.setFieldValue(settings, "sqlHelper", new InMemorySqlHelper());
		controller.settingService = settings;
		controller.homeConfig = new HomeConfig();
		controller.homeConfig.home = directory + File.separator;
		messages.setSettingService(settings);
		messages.setPropertiesUtils(new PropertiesUtils());
		messages.afterInjection();
		ReflectUtil.setFieldValue(controller, "m", messages);
	}

	@AfterEach
	void clearContext() {
		ContextHolder.currentRemove();
	}

	private Admin account(String id, boolean auth) {
		Admin admin = new Admin();
		admin.setId(id);
		admin.setName("user-" + id);
		admin.setType(1);
		admin.setAuth(auth);
		admin.setKey("K");
		admin.setApi(true);
		admin.setPass("hash");
		admin.setToken("token");
		admin.setTokenTimeout(123L);
		admin.setAutoKey("auto");
		return admin;
	}

	@Test
	void toRowsHidesSecrets() {
		var row = AdminController.toRows(List.of(account("A", true))).get(0);
		assertEquals(Set.of("id", "name", "auth", "key", "api", "type"), row.keySet());
		assertEquals("K", row.get("key"));
	}

	@Test
	void toRowsHidesKeyWhenAuthOff() {
		var row = AdminController.toRows(List.of(account("B", false))).get(0);
		assertTrue(row.containsKey("key"));
		assertNull(row.get("key"));
	}

	@Test
	void pagingFormPostRendersLegacyPage() {
		ContextHolder.currentSet(new FakeContext("/adminPage/admin").method("POST")
				.param("curr", "2").param("limit", "10").param("_csrf", "token"));
		Page<Admin> page = new Page<>();
		page.setCurr(2);
		List<Admin> accounts = List.of(account("B", false));
		controller.adminService = new AdminService() {
			@Override
			public Page search(Page page) {
				assertEquals(2, page.getCurr());
				page.setRecords(accounts);
				return page;
			}
		};

		ModelAndView view = controller.index(new ModelAndView(), page, null);

		assertEquals("/adminPage/admin/index.html", view.view());
		assertSame(page, view.model().get("page"));
		assertEquals(accounts, page.getRecords());
	}

	@Test
	void explicitVueOverridesLegacyPagingForm() {
		ContextHolder.currentSet(new FakeContext("/adminPage/admin").method("POST")
				.param("curr", "2").param("limit", "10").param("_csrf", "token").param("legacy", "0"));
		ModelAndView view = controller.index(new ModelAndView(), new Page<>(), "0");
		assertEquals("/adminPage/admin/spa.html", view.view());
	}

	@Test
	void getWithPagingParametersRendersVuePage() {
		ContextHolder.currentSet(new FakeContext("/adminPage/admin")
				.param("curr", "2").param("limit", "10").param("_csrf", "token"));
		ModelAndView view = controller.index(new ModelAndView(), new Page<>(), null);
		assertEquals("/adminPage/admin/spa.html", view.view());
	}

	@Test
	void pageDataReturnsRowsCountAndBrand() {
		ContextHolder.currentSet(new FakeContext("/adminPage/admin/pageData").session("limit", "20"));
		ReflectUtil.setFieldValue(controller, "projectName", "P");
		ReflectUtil.setFieldValue(controller, "adminService", new AdminService() {
			@Override
			public Page search(Page page) {
				assertEquals(20, page.getLimit());
				page.setCount(2L);
				page.setRecords(List.of(account("A", true), account("B", false)));
				return page;
			}
		});

		settings.set("brandLogoExt", "png");
		JsonResult result = controller.pageData(new Page<>());
		assertTrue(result.isSuccess());
		Map<?, ?> data = (Map<?, ?>) result.getObj();
		assertEquals(2L, data.get("count"));
		assertEquals(1, data.get("curr"));
		assertEquals(20, data.get("limit"));
		List<?> rows = (List<?>) data.get("records");
		assertEquals(2, rows.size());
		for (Object row : rows) {
			assertFalse(((Map<?, ?>) row).containsKey("pass"));
		}
		assertEquals(true, data.get("brandLogoSet"));
		assertEquals("P", data.get("projectName"));

		settings.set("brandLogoExt", "");
		Map<?, ?> noLogo = (Map<?, ?>) controller.pageData(new Page<>()).getObj();
		assertEquals(false, noLogo.get("brandLogoSet"));
	}

	@Test
	void roleUpdateAndDeleteUseTheSameLock() {
		AdminService service = new AdminService() {
			@Override
			public String deleteBlockReason(Collection<String> ids, String currentAdminId) {
				assertTrue(Thread.holdsLock(this), "The delete guard must hold the admin mutation lock");
				return super.deleteBlockReason(ids, currentAdminId);
			}

			@Override
			public void addOver(Admin admin, String[] groupIds) {
				assertTrue(Thread.holdsLock(this), "Role updates must hold the admin mutation lock");
				super.addOver(admin, groupIds);
			}
		};
		InMemorySqlHelper sql = new InMemorySqlHelper() {
			@Override
			public void deleteByIds(Collection<String> ids, Class<?> clazz) {
				assertTrue(Thread.holdsLock(service), "Deletion must keep the lock held by the guard");
				super.deleteByIds(ids, clazz);
			}
		};
		ReflectUtil.setFieldValue(service, "sqlHelper", sql);
		ReflectUtil.setFieldValue(controller, "sqlHelper", sql);
		controller.adminService = service;

		Admin caller = account("A", false);
		caller.setType(0);
		Admin target = account("B", false);
		target.setType(0);
		Admin edited = account("C", false);
		edited.setType(0);
		sql.insert(caller);
		sql.insert(target);
		sql.insert(edited);
		ContextHolder.currentSet(new FakeContext("/adminPage/admin/del").session("admin", caller));

		assertTrue(controller.del(target.getId()).isSuccess());
		assertNull(sql.findById(target.getId(), Admin.class));
		assertTrue(controller.addOver(edited.getId(), edited.getName(), edited.getApi(), 1, null).isSuccess());
		assertEquals(1, sql.findById(edited.getId(), Admin.class).getType());
	}

	private UploadedFile file(String name, int size) {
		String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase();
		return new UploadedFile("image/" + ext, size, new ByteArrayInputStream(new byte[size]), name, ext);
	}

	private void assertRejected(UploadedFile file, String key) {
		JsonResult result = controller.uploadLogo(file);
		assertFalse(result.isSuccess());
		assertNotNull(messages.get(key));
		assertEquals(messages.get(key), result.getMsg());
	}

	@Test
	void uploadLogoRejectsMissingFileWithI18n() {
		assertRejected(null, "adminStr.brandLogoSelectFirst");
	}

	@Test
	void uploadLogoRejectsGifWithI18n() {
		assertRejected(file("brand.gif", 32), "adminStr.brandLogoBadType");
	}

	@Test
	void uploadLogoRejectsOver200KbWithI18n() {
		assertRejected(file("a.png", 204801), "adminStr.brandLogoTooLarge");
	}

	@Test
	void uploadLogoAcceptsUppercaseExtAtLimit() throws IOException {
		assertTrue(controller.uploadLogo(file("LOGO.PNG", 204800)).isSuccess());
		assertEquals("png", settings.get("brandLogoExt"));
		assertEquals(204800, Files.size(directory.resolve("brand-logo.png")));
	}
}
