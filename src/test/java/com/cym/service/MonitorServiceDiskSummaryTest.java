package com.cym.service;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import com.cym.ext.DiskSummary;
import com.cym.service.MonitorService.FileStore;

/** E-835 Task 1：硬碟整體用量，同一個裝置只算一次，網路與虛擬檔案系統不計。 */
class MonitorServiceDiskSummaryTest {
    static final long G = 1073741824L;

    final MonitorService service = new MonitorService();

    /** 基本筆的容量：總共 20G、可用 15G（已用 5G）。 */
    static FileStore disk(String mount, String type, String volume) {
        return new FileStore(mount, type, volume, 20 * G, 15 * G);
    }

    static FileStore base() {
        return disk("/data", "ext4", "/dev/sda1");
    }

    /** 應被排除的一筆：100G 全滿，裝置與掛載點都和基本筆不同，漏掉排除時結果一定會變。 */
    static FileStore excluded(String type) {
        return new FileStore("/mnt/" + type, type, "vol-" + type, 100 * G, 0);
    }

    DiskSummary summaryOf(FileStore... stores) {
        service.fileStores = () -> List.of(stores);
        return service.getDiskSummary();
    }

    static void assertSummary(String used, String total, double percent, DiskSummary summary) {
        assertNotNull(summary);
        assertEquals(used, summary.getUsed());
        assertEquals(total, summary.getTotal());
        assertEquals(percent, summary.getPercent());
    }

    static void assertBaseOnly(DiskSummary summary) {
        assertSummary("5 GiB", "20 GiB", 25.0d, summary);
    }

    @Test void nineMountsOfOneVolumeCountOnce() {
        List<FileStore> stores = new ArrayList<>();
        stores.add(disk("/", "overlay", "overlay"));
        for (int i = 1; i <= 9; i++) {
            stores.add(disk("/data" + i, "ext4", "/dev/sda1"));
        }
        service.fileStores = () -> stores;
        assertBaseOnly(service.getDiskSummary());
    }

    @Test void twoVolumesOfSameSizeAreSummed() {
        // 只差 volume：用容量或掛載點去重都會少算一顆
        assertSummary("10 GiB", "40 GiB", 25.0d, summaryOf(base(), disk("/data", "ext4", "/dev/sdb1")));
    }

    @Test void blankVolumeUsesMountAsIdentity() {
        // null 與空字串混用；第三筆和第一筆同掛載點，不可重複計
        assertSummary("10 GiB", "40 GiB", 25.0d, summaryOf(disk("/data1", "ext4", null), disk("/data2", "ext4", ""),
                disk("/data1", "ext4", "")));
        // 同一種空值各測一次：直接拿 volume 去重會把兩個掛載點併成一筆
        assertSummary("10 GiB", "40 GiB", 25.0d, summaryOf(disk("/data1", "ext4", null), disk("/data2", "ext4", null),
                disk("/data1", "ext4", null)));
        assertSummary("10 GiB", "40 GiB", 25.0d, summaryOf(disk("/data1", "ext4", ""), disk("/data2", "ext4", ""),
                disk("/data1", "ext4", "")));
    }

    @Test void networkAndPseudoTypesAreExcluded() {
        assertBaseOnly(summaryOf(base(), excluded("nfs"), excluded("tmpfs"), excluded("fuse.sshfs")));
    }

    @Test void excludedTypesIgnoreCase() {
        assertBaseOnly(summaryOf(base(), excluded("NFS"), excluded("Tmpfs")));
    }

    @ParameterizedTest
    @ValueSource(strings = { "overlay", "tmpfs", "devtmpfs", "squashfs", "proc", "sysfs", "fuse", "fuseblk", "nfs",
            "nfs4", "cifs", "smbfs" })
    void everyExcludedTypeIsSkipped(String type) {
        assertBaseOnly(summaryOf(base(), excluded(type)));
    }

    @Test void onlyOverlayRootFallsBackToRoot() {
        assertBaseOnly(summaryOf(disk("/", "overlay", "overlay")));
    }

    @Test void allExcludedPicksRootAmongMany() {
        assertBaseOnly(summaryOf(excluded("tmpfs"), disk("/", "overlay", "overlay"), excluded("nfs")));
    }

    @Test void allExcludedWithoutRootIsNull() {
        assertNull(summaryOf(disk("/run", "tmpfs", "tmpfs")));
    }

    @Test void noStoresIsNull() {
        assertNull(summaryOf());
    }

    @Test void zeroTotalIsNull() {
        assertNull(summaryOf(new FileStore("/data", "ext4", "/dev/sda1", 0, 0)));
    }

    @Test void probeFailureIsNull() {
        service.fileStores = () -> { throw new IllegalStateException("oshi"); };
        // 例外往外丟時這一則會直接失敗
        assertNull(service.getDiskSummary());
    }
}
