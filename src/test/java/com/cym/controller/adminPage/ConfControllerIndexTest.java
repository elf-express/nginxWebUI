package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.cym.config.HomeConfig;
import com.cym.testsupport.FakeContext;
import cn.hutool.core.util.ReflectUtil;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ContextHolder;
import org.noear.solon.core.handle.ModelAndView;

class ConfControllerIndexTest {
    private final FakeContext context = new FakeContext("/adminPage/conf");
    private final ConfController controller = new ConfController();
    private final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();

    @BeforeEach
    void setUp() {
        ContextHolder.currentSet(context);
        HomeConfig home = new HomeConfig();
        home.home = "/h/";
        ReflectUtil.setFieldValue(controller, "homeConfig", home);
        controller.settingService = settings;
    }

    @AfterEach
    void tearDown() {
        ContextHolder.currentRemove();
    }

    private String view(String legacy) {
        return controller.index(new ModelAndView(), legacy).view();
    }

    @Test void spaParamHasNoEffect() {
        context.param("spa", "1");
        assertEquals("/adminPage/conf/spa.html", view(null));
    }

    @Test void legacyOneReturnsLegacy() {
        context.param("spa", "1");
        assertEquals("/adminPage/conf/index.html", view("1"));
    }

    @Test void defaultReturnsShell() {
        assertEquals("/adminPage/conf/spa.html", view(null));
    }

    @Test void defaultShellDoesNotWriteSettings() {
        settings.values.put("nginxPath", "/tmp/conf};/nginx.conf");
        assertEquals("/adminPage/conf/spa.html", view(null));
        assertEquals("/tmp/conf};/nginx.conf", settings.get("nginxPath"));
        context.param("spa", "1");
        assertEquals("/adminPage/conf/spa.html", view(null));
        assertEquals("/tmp/conf};/nginx.conf", settings.get("nginxPath"));
    }

    @Test void legacyShowsHandledValuesWithoutWriting() {
        settings.values.put("nginxPath", "/tmp/conf};/nginx.conf");
        assertEquals("/tmp/conf  }/nginx.conf", controller.index(new ModelAndView(), "1").model().get("nginxPath"));
        assertEquals("/tmp/conf};/nginx.conf", settings.get("nginxPath"));
    }
}
