package com.snowrush;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.client.ResponseErrorHandler;
import org.springframework.web.client.RestTemplate;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/**
 * v9.1 REST 接口集成测试（随机端口 + H2 MySQL 模式）：
 *  - POST /api/scores：单机完赛成绩提交（带 track，缺省 aurora），返回赛道/名次/积分/星级；
 *  - GET  /api/leaderboard?track=&mode=：按「赛道 × 赛制」隔离且按用时升序的排行榜；
 *  - GET  /api/best?track=&mode=、/api/me/records?track=&mode=：按赛道隔离的个人最佳与记录；
 *  - GET  /api/achievements、GET /api/shop：五条赛道 × 三赛制阈值、星星余额与皮肤固定价格；
 *  - POST /api/shop/unlock：用星星兑换飞艇，错误分支走统一 {type:"error", message} 结构。
 */
@ActiveProfiles("test")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "spring.datasource.url=jdbc:h2:mem:achapi;MODE=MySQL;DB_CLOSE_DELAY=-1")
class AchievementControllerTest {

    @LocalServerPort
    int port;

    private final RestTemplate rest = quietRest();

    private String url(String path) {
        return "http://localhost:" + port + path;
    }

    private HttpHeaders auth(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        return headers;
    }

    private String register(String username) {
        ResponseEntity<Map> resp = rest.postForEntity(url("/api/auth/register"),
                Map.of("username", username, "password", "secret123", "nickname", "昵称" + username), Map.class);
        assertEquals(HttpStatus.OK, resp.getStatusCode());
        return (String) resp.getBody().get("token");
    }

    private ResponseEntity<Map> get(String path, String token) {
        return rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(auth(token)), Map.class);
    }

    private ResponseEntity<List> getList(String path, String token) {
        return rest.exchange(url(path), HttpMethod.GET, new HttpEntity<>(auth(token)), List.class);
    }

    private ResponseEntity<Map> post(String path, String token, Object body) {
        HttpHeaders headers = token == null ? new HttpHeaders() : auth(token);
        return rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, headers), Map.class);
    }

    private static Map<String, Object> score(String track, String mode, long totalMs, long bestLapMs) {
        return Map.of("track", track, "mode", mode, "laps", 1, "totalMs", totalMs, "bestLapMs", bestLapMs,
                "topSpeedKph", 700, "boostCount", 2, "collisions", 1);
    }

    /** 不带 track 的旧客户端载荷：服务端应回退到 aurora。 */
    private static Map<String, Object> legacyScore(String mode, long totalMs, long bestLapMs) {
        return Map.of("mode", mode, "laps", 1, "totalMs", totalMs, "bestLapMs", bestLapMs,
                "topSpeedKph", 700, "boostCount", 2, "collisions", 1);
    }

    private static RestTemplate quietRest() {
        RestTemplate t = new RestTemplate();
        t.setErrorHandler(new ResponseErrorHandler() {
            public boolean hasError(ClientHttpResponse r) { return false; }
            public void handleError(ClientHttpResponse r) {}
        });
        return t;
    }

    @Test
    void scoresEndpointRequiresLogin() {
        ResponseEntity<Map> resp = post("/api/scores", null, score("aurora", "sprint", 91_000, 91_000));
        assertEquals(HttpStatus.UNAUTHORIZED, resp.getStatusCode());
        assertEquals(HttpStatus.UNAUTHORIZED, get("/api/achievements", "not-a-valid-token").getStatusCode());
        assertEquals(HttpStatus.UNAUTHORIZED, post("/api/shop/unlock", null, Map.of("skinId", "overtone")).getStatusCode());
    }

    @Test
    void freshAccountHas45ProducibleStarsAcrossFiveTracksAndFixedPrices() {
        String token = register("ach_api_new");
        var ach = get("/api/achievements", token);
        assertEquals(HttpStatus.OK, ach.getStatusCode());
        Map body = ach.getBody();
        assertEquals(5, body.get("trackCount"));
        assertEquals(9, body.get("maxStarsPerTrack"));
        assertEquals(45, body.get("totalStars"));
        assertEquals(0, body.get("earnedStars"));
        assertEquals(0, body.get("balanceStars"));

        List<Map> tracks = (List<Map>) body.get("tracks");
        assertEquals(List.of("aurora", "magma", "neon", "cryo", "solar"),
                tracks.stream().map(t -> t.get("track")).toList(), "五条赛道按展示顺序返回");
        assertTrue(tracks.stream().allMatch(t -> ((Number) t.get("maxStars")).intValue() == 9
                && ((Number) t.get("earnedStars")).intValue() == 0));

        List<Map> modes = (List<Map>) body.get("modes");
        assertEquals(15, modes.size(), "5 赛道 × 3 赛制");
        // 每条赛道三条模式顺序固定为 sprint/circuit/grandprix，且带 track 字段与三档阈值
        for (int i = 0; i < tracks.size(); i++) {
            Map tr = tracks.get(i);
            List<Map> trackModes = (List<Map>) tr.get("modes");
            assertEquals(List.of("sprint", "circuit", "grandprix"),
                    trackModes.stream().map(m -> m.get("mode")).toList());
            assertTrue(trackModes.stream().allMatch(m -> tr.get("track").equals(m.get("track"))
                    && ((Number) m.get("stars")).intValue() == 0 && m.get("bestTotalMs") == null));
        }
        Map auroraSprint = (Map) ((List<Map>) tracks.get(0).get("modes")).get(0);
        assertTrue(((Number) auroraSprint.get("threeStarMs")).longValue()
                < ((Number) auroraSprint.get("twoStarMs")).longValue());
        assertTrue(((Number) auroraSprint.get("twoStarMs")).longValue()
                < ((Number) auroraSprint.get("oneStarMs")).longValue());

        var shop = get("/api/shop", token);
        assertEquals(HttpStatus.OK, shop.getStatusCode());
        List<Map> skins = (List<Map>) shop.getBody().get("skins");
        assertEquals(5, skins.size());
        assertEquals(List.of("feisar", "overtone", "xstarfighter", "fighter", "ship03"),
                skins.stream().map(s -> s.get("id")).toList());
        assertEquals(List.of(0, 4, 8, 13, 19), skins.stream().map(s -> ((Number) s.get("price")).intValue()).toList(),
                "飞艇兑换价格 0/4/8/13/19 逐艘递增");
        assertEquals(true, skins.get(0).get("owned"));
        assertEquals(false, skins.get(1).get("owned"));
    }

    @Test
    void singlePlayerScoreIsPersistedRankedAndAwardsStarsPerTrackMode() {
        String token = register("ach_api_run");
        // 单圈 91s：aurora sprint 3★（3★ 阈值 91s，含边界）
        var submit = post("/api/scores", token, score("aurora", "sprint", 91_000, 91_000));
        assertEquals(HttpStatus.OK, submit.getStatusCode());
        Map body = submit.getBody();
        assertEquals(true, body.get("ok"));
        assertNotNull(body.get("recordId"));
        assertEquals("aurora", body.get("track"));
        // 同一测试库内其它用例可能已提交更快/更慢成绩，只要求名次为合法正整数
        assertTrue(((Number) body.get("rank")).intValue() >= 1, "完赛后必有名次");
        assertEquals(91_000, body.get("bestTotalMs"));
        assertEquals(3, body.get("stars"));
        assertEquals(3, body.get("starsTotal"));
        assertEquals(3, body.get("balanceStars"));

        // 成绩已登记：个人最佳与排行榜立即可查（显式带 track）
        var best = get("/api/best?track=aurora&mode=sprint", token);
        assertEquals(91_000, best.getBody().get("best"));
        assertEquals("aurora", best.getBody().get("track"));
        var bestDefault = get("/api/best?mode=sprint", token);
        assertEquals(91_000, bestDefault.getBody().get("best"), "缺省 track 回退 aurora");
        var board = getList("/api/leaderboard?track=aurora&mode=sprint", token);
        assertEquals(HttpStatus.OK, board.getStatusCode());
        assertTrue(board.getBody().stream().anyMatch(row -> "ach_api_run".equals(((Map) row).get("username"))));
        assertTrue(board.getBody().stream().allMatch(row -> "aurora".equals(((Map) row).get("track"))
                && "sprint".equals(((Map) row).get("mode"))), "榜单只含该赛道该赛制");
        // 名次与用时升序一致
        List<Map> rows = (List<Map>) board.getBody();
        for (int i = 1; i < rows.size(); i++) {
            assertTrue(((Number) rows.get(i - 1).get("totalMs")).longValue()
                    <= ((Number) rows.get(i).get("totalMs")).longValue(), "按用时从短到长排序");
        }
        var legacyBoard = getList("/api/leaderboard?mode=sprint", token);
        assertTrue(legacyBoard.getBody().stream().allMatch(row -> "aurora".equals(((Map) row).get("track"))),
                "缺省 track 的旧调用只返回 aurora");

        // 成就是否同步：aurora 赛道 sprint 3 星
        var ach = get("/api/achievements", token);
        Map aurora = ((List<Map>) ach.getBody().get("tracks")).stream()
                .filter(t -> "aurora".equals(t.get("track"))).findFirst().orElseThrow();
        Map sprint = ((List<Map>) aurora.get("modes")).stream()
                .filter(m -> "sprint".equals(m.get("mode"))).findFirst().orElseThrow();
        assertEquals(3, sprint.get("stars"));
        assertEquals(91_000, sprint.get("bestTotalMs"));
        assertEquals(3, ach.getBody().get("earnedStars"));

        // 同一赛道同一赛制更慢的一场：累计不重复加星
        var slower = post("/api/scores", token, score("aurora", "sprint", 110_000, 110_000));
        assertEquals(HttpStatus.OK, slower.getStatusCode());
        assertEquals(1, slower.getBody().get("stars"));
        assertEquals(3, slower.getBody().get("starsTotal"));
        assertEquals(91_000, slower.getBody().get("bestTotalMs"));

        // 另一赛道同一赛制：独立排行榜、独立个人最佳、独立评星
        var neon = post("/api/scores", token, score("neon", "sprint", 103_000, 103_000));
        assertEquals(HttpStatus.OK, neon.getStatusCode());
        assertEquals("neon", neon.getBody().get("track"));
        assertEquals(3, neon.getBody().get("stars"), "neon sprint 103s ≤ 104s → 3★");
        assertEquals(6, neon.getBody().get("starsTotal"), "aurora 3 + neon 3");
        var neonBest = get("/api/best?track=neon&mode=sprint", token);
        assertEquals(103_000, neonBest.getBody().get("best"), "neon 个人最佳与 aurora 隔离");
        var auroraBest = get("/api/best?track=aurora&mode=sprint", token);
        assertEquals(91_000, auroraBest.getBody().get("best"));
        var neonBoard = getList("/api/leaderboard?track=neon&mode=sprint", token);
        assertTrue(neonBoard.getBody().stream().anyMatch(row -> "ach_api_run".equals(((Map) row).get("username"))));
        assertTrue(neonBoard.getBody().stream().noneMatch(row -> ((Number) ((Map) row).get("totalMs")).longValue() == 91_000
                && "aurora".equals(((Map) row).get("track"))));
        var auroraBoard = getList("/api/leaderboard?track=aurora&mode=sprint", token);
        assertTrue(auroraBoard.getBody().stream().noneMatch(row -> "neon".equals(((Map) row).get("track"))));
        // /api/me/records 支持 track 过滤
        var neonRecords = getList("/api/me/records?track=neon&mode=sprint", token);
        assertEquals(1, neonRecords.getBody().size());
        assertEquals("neon", ((Map) neonRecords.getBody().get(0)).get("track"));
        var allRecords = getList("/api/me/records?mode=sprint", token);
        assertEquals(3, allRecords.getBody().size(), "不带 track 返回全部赛道的 sprint 记录");

        // 旧客户端载荷（无 track）回退到 aurora
        String token2 = register("ach_api_legacy");
        var legacy = post("/api/scores", token2, legacyScore("sprint", 100_000, 100_000));
        assertEquals(HttpStatus.OK, legacy.getStatusCode());
        assertEquals("aurora", legacy.getBody().get("track"));
        assertEquals(2, legacy.getBody().get("stars"), "aurora sprint 100s = 2★");
    }

    @Test
    void invalidScoreBodyReturnsUnifiedError() {
        String token = register("ach_api_bad");
        // 完赛时间过短
        var tooFast = post("/api/scores", token, score("aurora", "sprint", 1_000, 1_000));
        assertEquals(HttpStatus.BAD_REQUEST, tooFast.getStatusCode());
        assertEquals("error", tooFast.getBody().get("type"));
        // 缺字段
        var missing = post("/api/scores", token, Map.of("mode", "sprint"));
        assertEquals(HttpStatus.BAD_REQUEST, missing.getStatusCode());
        // 非法赛制
        var mode = post("/api/scores", token, score("aurora", "endless", 91_000, 91_000));
        assertEquals(HttpStatus.BAD_REQUEST, mode.getStatusCode());
        // 非法赛道
        var track = post("/api/scores", token, score("luna", "sprint", 91_000, 91_000));
        assertEquals(HttpStatus.BAD_REQUEST, track.getStatusCode());
        assertEquals("error", track.getBody().get("type"));
        // 查询非法赛道同样 400
        assertEquals(HttpStatus.BAD_REQUEST, get("/api/best?track=luna&mode=sprint", token).getStatusCode());
        var badBoard = get("/api/leaderboard?track=luna&mode=sprint", token);
        assertEquals(HttpStatus.BAD_REQUEST, badBoard.getStatusCode());
        assertEquals("error", badBoard.getBody().get("type"));
        // 圈速矛盾
        var conflict = post("/api/scores", token, score("aurora", "circuit", 100_000, 40_000));
        assertEquals(HttpStatus.BAD_REQUEST, conflict.getStatusCode());
    }

    @Test
    void shopUnlockFlowThroughRest() {
        String token = register("ach_api_shop");
        // aurora sprint 91s = 3★；aurora circuit 290s = 2★（270s < 290s ≤ 298s）→ 合计 5★
        post("/api/scores", token, score("aurora", "sprint", 91_000, 91_000));
        var c = post("/api/scores", token, score("aurora", "circuit", 290_000, 290_000 / 3));
        assertEquals(HttpStatus.OK, c.getStatusCode());
        assertEquals(2, c.getBody().get("stars"));
        assertEquals(5, c.getBody().get("starsTotal"));

        // 兑换 overtone（4★）→ 花费 4，余额 1
        var unlock = post("/api/shop/unlock", token, Map.of("skinId", "overtone"));
        assertEquals(HttpStatus.OK, unlock.getStatusCode());
        assertEquals("overtone", unlock.getBody().get("skinId"));
        assertEquals(4, unlock.getBody().get("price"));
        Map progress = (Map) unlock.getBody().get("progress");
        assertEquals(5, progress.get("earnedStars"));
        assertEquals(4, progress.get("spentStars"));
        assertEquals(1, progress.get("balanceStars"));

        // 重复兑换 → 409
        var dup = post("/api/shop/unlock", token, Map.of("skinId", "overtone"));
        assertEquals(HttpStatus.CONFLICT, dup.getStatusCode());
        assertEquals("error", dup.getBody().get("type"));

        // 免费皮肤 → 400；未知皮肤 → 404
        assertEquals(HttpStatus.BAD_REQUEST, post("/api/shop/unlock", token, Map.of("skinId", "feisar")).getStatusCode());
        assertEquals(HttpStatus.NOT_FOUND, post("/api/shop/unlock", token, Map.of("skinId", "nope")).getStatusCode());

        // 余额 1★：兑换 xstarfighter（8★）余额不足 → 400
        var poor = post("/api/shop/unlock", token, Map.of("skinId", "xstarfighter"));
        assertEquals(HttpStatus.BAD_REQUEST, poor.getStatusCode());
        assertTrue(String.valueOf(poor.getBody().get("message")).contains("星星不足"));

        // 再拿 6★：neon sprint 103s(3★) + neon circuit 320s(2★) + solar sprint 80s(3★) → 累计 13★，余额 9★
        assertEquals(3, post("/api/scores", token, score("neon", "sprint", 103_000, 103_000)).getBody().get("stars"));
        assertEquals(2, post("/api/scores", token, score("neon", "circuit", 320_000, 320_000 / 3)).getBody().get("stars"));
        assertEquals(3, post("/api/scores", token, score("solar", "sprint", 80_000, 80_000)).getBody().get("stars"));

        // 兑换 xstarfighter（8★）→ 余额 1★
        var xstar = post("/api/shop/unlock", token, Map.of("skinId", "xstarfighter"));
        assertEquals(HttpStatus.OK, xstar.getStatusCode());
        assertEquals(8, xstar.getBody().get("price"));
        Map p2 = (Map) xstar.getBody().get("progress");
        assertEquals(13, p2.get("earnedStars"));
        assertEquals(12, p2.get("spentStars"));
        assertEquals(1, p2.get("balanceStars"));

        // 再兑换 ship03（19★）余额不足
        var poor2 = post("/api/shop/unlock", token, Map.of("skinId", "ship03"));
        assertEquals(HttpStatus.BAD_REQUEST, poor2.getStatusCode());
        // /api/shop 反映最新持有状态
        var shop = get("/api/shop", token);
        List<Map> skins = (List<Map>) shop.getBody().get("skins");
        assertTrue(skins.stream().anyMatch(s -> "overtone".equals(s.get("id")) && Boolean.TRUE.equals(s.get("owned"))));
        assertTrue(skins.stream().anyMatch(s -> "xstarfighter".equals(s.get("id")) && Boolean.TRUE.equals(s.get("owned"))));
        assertTrue(skins.stream().anyMatch(s -> "ship03".equals(s.get("id")) && Boolean.FALSE.equals(s.get("owned"))));
    }
}
