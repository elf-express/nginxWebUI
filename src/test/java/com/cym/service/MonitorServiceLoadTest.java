package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import com.cym.ext.MonitorInfo;
import com.cym.service.MonitorService.SystemProbe;

/** E-739 Task 1：CPU 使用率格式。 */
class MonitorServiceLoadTest {

    static SystemProbe probe(double cpuFree, long memTotal, long memAvailable) {
        return new SystemProbe() {
            public double cpuFree() { return cpuFree; }
            public int physicalCores() { return 4; }
            public int logicalCores() { return 8; }
            public long memTotal() { return memTotal; }
            public long memAvailable() { return memAvailable; }
        };
    }

    @Test void ratiosBelowOnePadWithZero() {
        MonitorService service = new MonitorService();
        service.probe = probe(99.5d, 1000L, 995L);
        MonitorInfo info = service.getMonitorInfoOshi();
        assertEquals("0.50%", info.getCpuRatio());
        assertEquals("0.50%", info.getMemRatio());
        assertEquals(4, info.getCpuCount());
        assertEquals(8, info.getThreadCount());
    }

    @Test void cpuRatioUsesTwoDecimals() {
        assertEquals("0.50%", MonitorService.cpuRatio(99.5d));
        assertEquals("12.35%", MonitorService.cpuRatio(87.654d));
        assertEquals("100.00%", MonitorService.cpuRatio(0d));
        assertEquals("0.00%", MonitorService.cpuRatio(100d));
    }

    @Test void memRatioUsesTwoDecimals() {
        assertEquals("0.50%", MonitorService.memRatio(5L, 1000L));
        assertEquals("50.00%", MonitorService.memRatio(1L, 2L));
        assertEquals("0.00%", MonitorService.memRatio(0L, 0L));
    }

    @Test void probeExceptionPropagates() {
        MonitorService service = new MonitorService();
        service.probe = new SystemProbe() {
            public double cpuFree() { throw new IllegalStateException("oshi"); }
            public int physicalCores() { return 1; }
            public int logicalCores() { return 1; }
            public long memTotal() { return 1; }
            public long memAvailable() { return 1; }
        };
        assertThrows(IllegalStateException.class, service::getMonitorInfoOshi);
    }
}
