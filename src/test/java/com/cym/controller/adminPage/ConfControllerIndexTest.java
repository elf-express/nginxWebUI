package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.cym.config.HomeConfig;
import cn.hutool.core.util.ReflectUtil;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.noear.solon.core.handle.ModelAndView;

class ConfControllerIndexTest {
    private final ConfController controller = new ConfController();
    private final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();

    @BeforeEach
    void setUp() {
        HomeConfig home = new HomeConfig();
        home.home = "/h/";
        ReflectUtil.setFieldValue(controller, "homeConfig", home);
        controller.settingService = settings;
    }

    private String view(String legacy, String spa) {
        return controller.index(new ModelAndView(), legacy, spa).view();
    }

    @Test void spaOneReturnsShell() {
        assertEquals("/adminPage/conf/spa.html", view(null, "1"));
    }

    @Test void legacyWinsOverSpa() {
        assertEquals("/adminPage/conf/index.html", view("1", "1"));
    }

    @Test void defaultIsLegacy() {
        assertEquals("/adminPage/conf/index.html", view(null, null));
    }

    @Test void shellDoesNotWriteSettings() {
        settings.values.put("nginxPath", "/tmp/conf};/nginx.conf");
        view(null, "1");
        assertEquals("/tmp/conf};/nginx.conf", settings.get("nginxPath"));
    }

    @Test void legacyWritesHandledValues() {
        settings.values.put("nginxPath", "/tmp/conf};/nginx.conf");
        view("1", null);
        assertEquals("/tmp/conf  }/nginx.conf", settings.get("nginxPath"));
    }
}
