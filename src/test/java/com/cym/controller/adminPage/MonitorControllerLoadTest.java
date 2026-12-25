package com.cym.controller.adminPage;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;
import java.util.function.LongConsumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import cn.hutool.core.util.ReflectUtil;
import com.cym.ext.MonitorInfo;
import com.cym.ext.NetworkInfo;
import com.cym.service.MonitorService;
import com.cym.service.MonitorService.NetCounter;
import com.cym.service.MonitorService.SystemProbe;
import com.cym.testsupport.TestMessages;
import com.cym.utils.JsonResult;
import com.cym.utils.MessageUtils;

/** E-739 Task 1：load 的格式與例外、network 不阻塞。 */
class MonitorControllerLoadTest {
    final MonitorController controller = new MonitorController();
    final MonitorService service = new MonitorService();
    final ConfControllerPathGuardTest.Settings settings = new ConfControllerPathGuardTest.Settings();
    final MessageUtils messages = TestMessages.load();
    final List<Long> sleeps = new ArrayList<>();
    long now;
    long recv;

    @BeforeEach void setup() {
        ReflectUtil.setFieldValue(messages, "settingService", settings);
        ReflectUtil.setFieldValue(controller, "m", messages);
        controller.monitorService = service;
        ReflectUtil.setFieldValue(service, "clock", (LongSupplier) () -> now);
        ReflectUtil.setFieldValue(service, "sleeper", (LongConsumer) ms -> { sleeps.add(ms); now += ms; });
        ReflectUtil.setFieldValue(service, "netCounters",
                (Supplier<List<NetCounter>>) () -> List.of(new NetCounter("eth0", false, 0, recv)));
    }

    static SystemProbe probe(double cpuFree, long total, long available) {
        return new SystemProbe() {
            @Override public double cpuFree() { return cpuFree; }
            @Override public int physicalCores() { return 2; }
            @Override public int logicalCores() { return 4; }
            @Override public long memTotal() { return total; }
            @Override public long memAvailable() { return available; }
        };
    }

    @Test void loadFormatsRatios() {
        ReflectUtil.setFieldValue(service, "probe", probe(99.5d, 1000L, 995L));
        JsonResult result = controller.load();
        assertTrue(result.isSuccess());
        MonitorInfo info = (MonitorInfo) result.getObj();
        assertEquals("0.50%", info.getCpuRatio());
        assertEquals("0.50%", info.getMemRatio());
    }

    @Test void loadReturnsErrorWhenProbeThrows() {
        ReflectUtil.setFieldValue(service, "probe", new SystemProbe() {
            @Override public double cpuFree() { return 1; }
            @Override public int physicalCores() { return 1; }
            @Override public int logicalCores() { return 1; }
            @Override public long memTotal() { throw new IllegalStateException("oshi"); }
            @Override public long memAvailable() { return 1; }
        });
        JsonResult result = controller.load();
        assertFalse(result.isSuccess());
        assertEquals(messages.get("commonStr.errorInfo"), result.getMsg());
        assertNull(result.getObj());
    }

    @Test void networkOnlyBlocksOnFirstCall() {
        assertTrue(controller.network().isSuccess());
        assertEquals(List.of(1000L), sleeps);
        for (int i = 0; i < 10; i++) {
            now += 2000;
            recv += 2048 * 2;
            JsonResult result = controller.network();
            assertTrue(result.isSuccess());
            assertEquals(2.00d, ((NetworkInfo) result.getObj()).getReceive());
        }
        assertEquals(List.of(1000L), sleeps);
    }

    @Test void twoCallsWithinHalfSecondReturnSameValues() {
        controller.network();
        now += 2000;
        recv += 4096;
        NetworkInfo first = (NetworkInfo) controller.network().getObj();
        now += 500;
        recv += 1_000_000;
        NetworkInfo second = (NetworkInfo) controller.network().getObj();
        assertEquals(first.getReceive(), second.getReceive());
        assertEquals(first.getSend(), second.getSend());
    }
}
