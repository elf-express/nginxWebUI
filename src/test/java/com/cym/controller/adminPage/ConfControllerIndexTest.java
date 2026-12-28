package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.cym.testsupport.FakeContext;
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
        controller.settingService = settings;
    }

    @AfterEach
    void tearDown() {
        ContextHolder.currentRemove();
    }

    private String view() {
        return controller.index(new ModelAndView()).view();
    }

    @Test void spaParamHasNoEffect() {
        context.param("spa", "1");
        assertEquals("/adminPage/conf/spa.html", view());
    }

    @Test void defaultReturnsShell() {
        context.param("legacy", "1");
        assertEquals("/adminPage/conf/spa.html", view());
    }

    @Test void defaultShellDoesNotWriteSettings() {
        settings.values.put("nginxPath", "/tmp/conf};/nginx.conf");
        assertEquals("/adminPage/conf/spa.html", view());
        assertEquals("/tmp/conf};/nginx.conf", settings.get("nginxPath"));
        context.param("spa", "1");
        assertEquals("/adminPage/conf/spa.html", view());
        assertEquals("/tmp/conf};/nginx.conf", settings.get("nginxPath"));
    }
}
