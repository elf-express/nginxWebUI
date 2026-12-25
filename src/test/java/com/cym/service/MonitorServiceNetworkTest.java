package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.cym.ext.NetworkInfo;
import com.cym.service.MonitorService.NetCounter;

/** E-739 Task 1：網速以位元組計算並排除虛擬介面、網速端點不阻塞。 */
class MonitorServiceNetworkTest {
    final MonitorService service = new MonitorService();
    final Deque<List<NetCounter>> samples = new ArrayDeque<>();
    final List<Long> sleeps = new ArrayList<>();
    long now;
    int sampled;

    @BeforeEach void setup() {
        now = 0;
        service.clock = () -> now;
        service.sleeper = ms -> { sleeps.add(ms); now += ms; };
        service.netCounters = () -> { sampled++; return samples.removeFirst(); };
    }

    static NetCounter nic(String name, long sent, long recv) {
        return new NetCounter(name, false, sent, recv);
    }

    static NetCounter loop(String name, long sent, long recv) {
        return new NetCounter(name, true, sent, recv);
    }

    @Test void firstSampleWaitsOneSecond() {
        samples.add(List.of(nic("eth0", 0, 0)));
        samples.add(List.of(nic("eth0", 0, 0)));
        service.getNetworkInfo();
        assertEquals(List.of(1000L), sleeps);
        assertEquals(2, sampled);
    }

    @Test void bytesCountedExcludingVirtualAndLoopback() {
        samples.add(List.of(nic("eth0", 0, 0), loop("lo", 0, 0), nic("veth0", 0, 0)));
        samples.add(List.of(nic("eth0", 0, 2048), loop("lo", 0, 1048576), nic("veth0", 0, 1048576)));
        NetworkInfo info = service.getNetworkInfo();
        assertEquals(2.00d, info.getReceive());
        assertEquals(0.00d, info.getSend());
        assertTrue(info.getTime().matches("^\\d\\d:\\d\\d:\\d\\d$"), info.getTime());
    }

    @Test void withinOneSecondReturnsLastResult() {
        samples.add(List.of(nic("eth0", 0, 0)));
        samples.add(List.of(nic("eth0", 0, 2048)));
        NetworkInfo first = service.getNetworkInfo();
        now += 500;
        samples.add(List.of(nic("eth0", 999999, 999999)));
        NetworkInfo second = service.getNetworkInfo();
        assertEquals(2, sampled);
        assertEquals(first.getSend(), second.getSend());
        assertEquals(first.getReceive(), second.getReceive());
        assertEquals(first.getTime(), second.getTime());
    }

    @Test void afterOneSecondRecomputes() {
        samples.add(List.of(nic("eth0", 0, 0)));
        samples.add(List.of(nic("eth0", 0, 0)));
        service.getNetworkInfo();
        now += 2000;
        samples.add(List.of(nic("eth0", 4096, 0)));
        NetworkInfo info = service.getNetworkInfo();
        assertEquals(3, sampled);
        assertEquals(List.of(1000L), sleeps);
        assertEquals(2.00d, info.getSend());
        assertEquals(0.00d, info.getReceive());
    }

    @Test void counterResetNeverNegative() {
        samples.add(List.of(nic("eth0", 10_000_000, 10_000_000)));
        samples.add(List.of(nic("eth0", 10, 10)));
        NetworkInfo info = service.getNetworkInfo();
        assertEquals(0.00d, info.getSend());
        assertEquals(0.00d, info.getReceive());
    }

    @Test void interfaceAddedOrRemovedIgnored() {
        samples.add(List.of(nic("eth0", 0, 0), nic("eth1", 0, 0)));
        samples.add(List.of(nic("eth0", 0, 1024), nic("eth2", 0, 1048576)));
        NetworkInfo info = service.getNetworkInfo();
        assertEquals(1.00d, info.getReceive());
        assertEquals(0.00d, info.getSend());
    }

    @Test void excludedPrefixes() {
        assertFalse(MonitorService.counted(nic("docker0", 0, 0)));
        assertFalse(MonitorService.counted(nic("br-1a2b", 0, 0)));
        assertFalse(MonitorService.counted(nic("virbr0", 0, 0)));
        assertFalse(MonitorService.counted(nic("veth9", 0, 0)));
        assertFalse(MonitorService.counted(loop("lo", 0, 0)));
        assertFalse(MonitorService.counted(loop("eth0", 0, 0)));
        assertTrue(MonitorService.counted(nic("eth0", 0, 0)));
        assertTrue(MonitorService.counted(nic("ens3", 0, 0)));
        assertTrue(MonitorService.counted(nic("wlan0", 0, 0)));
    }

    @Test void halfMegabytePerSecondRoundsToTwoDecimals() {
        samples.add(List.of(nic("eth0", 0, 0)));
        samples.add(List.of(nic("eth0", 0, 1500)));
        assertEquals(1.46d, service.getNetworkInfo().getReceive());
    }
}
