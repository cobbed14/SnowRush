package com.snowrush.game;

import com.snowrush.common.ApiException;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 五条赛道的稳定 id 与显示名（与 client/src/config.js TRACKS、arena-tracks.json 同源）。
 * 成绩、个人最佳、排行榜与成就星星都以 track + mode 为维度。
 */
public final class TrackCatalog {

    public record TrackDef(String id, String name, String nameZh) {}

    public static final String DEFAULT_TRACK = "aurora";

    /** 展示顺序：01 极光回旋 → 05 流金沙海。 */
    public static final List<String> IDS = List.of("aurora", "magma", "neon", "cryo", "solar");

    public static final Map<String, TrackDef> TRACKS = buildTracks();

    private TrackCatalog() {}

    private static Map<String, TrackDef> buildTracks() {
        Map<String, TrackDef> map = new LinkedHashMap<>();
        map.put("aurora", new TrackDef("aurora", "AURORA VERTIGO", "极光回旋"));
        map.put("magma", new TrackDef("magma", "CINDER CALDERA", "赤焰火山"));
        map.put("neon", new TrackDef("neon", "NEON METROPOLIS", "霓虹都会"));
        map.put("cryo", new TrackDef("cryo", "VERDANT MAW", "幽林秘境"));
        map.put("solar", new TrackDef("solar", "DUNE EMPIRE", "流金沙海"));
        return Collections.unmodifiableMap(map);
    }

    /** 校验并归一化赛道 id；缺省（null/空白）回退到 aurora（兼容旧客户端与 v9.0 之前的成绩）。 */
    public static String resolve(String rawTrack) {
        if (rawTrack == null || rawTrack.isBlank()) return DEFAULT_TRACK;
        String id = rawTrack.trim().toLowerCase(Locale.ROOT);
        if (!TRACKS.containsKey(id)) {
            throw ApiException.badRequest("非法赛道: " + rawTrack + "（仅支持 " + String.join("、", IDS) + "）");
        }
        return id;
    }

    /** 与 resolve 相同，但不接受缺省值（查询参数缺省时由调用方决定默认）。 */
    public static String require(String rawTrack) {
        if (rawTrack == null || rawTrack.isBlank()) {
            throw ApiException.badRequest("缺少赛道 track");
        }
        return resolve(rawTrack);
    }

    public static TrackDef def(String track) {
        return TRACKS.get(resolve(track));
    }
}
