package com.snowrush;

import com.snowrush.game.AchievementService;
import com.snowrush.game.GameService;
import com.snowrush.game.TrackCatalog;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;

import static org.junit.jupiter.api.Assertions.*;

/**
 * v9.1 星星总产出与定价：赛道集合由 TrackCatalog 固定为五条（不再受 TRACK_COUNT 配置影响）。
 * 总产出 = 5 赛道 × 3 赛制 × 3 星 = 45；飞艇价格为固定星数 0 / 4 / 8 / 13 / 19（合计 44，留 1 星余量）。
 * 即使环境中残留旧的 snowrush.achievements.track-count 配置，结果也必须恒为 45 星与固定价格。
 */
@ActiveProfiles("test")
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:achscale;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "snowrush.achievements.track-count=1"
})
class AchievementScalingTest {

    @Autowired
    AchievementService achievements;
    @Autowired
    GameService gameService;

    @Test
    void fiveTracksAlwaysProduce45StarsAndPricesAreFixed() {
        assertEquals(5, achievements.trackCount(), "赛道数恒为 TrackCatalog 的五条");
        assertEquals(9, achievements.maxStarsPerTrack());
        assertEquals(45, achievements.totalStars());
        assertEquals(AchievementService.SKINS.size(), 5, "皮肤数量固定 5 艘");
        assertEquals(0, achievements.priceOf("feisar"));
        assertEquals(4, achievements.priceOf("overtone"));
        assertEquals(8, achievements.priceOf("xstarfighter"));
        assertEquals(13, achievements.priceOf("fighter"));
        assertEquals(19, achievements.priceOf("ship03"));
        assertEquals(44, achievements.priceOf("overtone") + achievements.priceOf("xstarfighter")
                + achievements.priceOf("fighter") + achievements.priceOf("ship03"));
        assertTrue(achievements.priceOf("overtone") < achievements.priceOf("xstarfighter")
                && achievements.priceOf("xstarfighter") < achievements.priceOf("fighter")
                && achievements.priceOf("fighter") < achievements.priceOf("ship03"), "逐艘严格递增");
        // 15 条（赛道 × 赛制）进度与 5×3 阈值表
        var progress = achievements.progress(999_999L);
        assertEquals(5, progress.tracks().size());
        assertEquals(15, progress.modes().size());
        assertEquals(TrackCatalog.IDS, progress.tracks().stream().map(t -> t.track()).toList());
        for (var track : progress.tracks()) {
            assertEquals(GameService.MODES.keySet(), track.modes().stream().map(m -> m.mode()).collect(java.util.stream.Collectors.toSet()));
            assertTrue(track.modes().stream().allMatch(m -> track.track().equals(m.track())));
        }
    }
}
