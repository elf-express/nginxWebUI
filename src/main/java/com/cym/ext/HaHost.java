package com.cym.ext;

import java.util.List;

/** keepalived 容器寫的 host.json；time 是寫入時間（毫秒），interfaces 也包含本機正持有的 VIP */
public record HaHost(long time, List<HaNic> interfaces) {
}
