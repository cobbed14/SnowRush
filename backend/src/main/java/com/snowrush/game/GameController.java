package com.snowrush.game;

import com.snowrush.auth.AuthService;
import com.snowrush.common.ApiException;
import com.snowrush.domain.RaceRecord;
import com.snowrush.domain.User;
import com.snowrush.repository.UserRepository;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 游戏数据接口：排行榜、个人战绩、配对码。
 */
@RestController
@RequestMapping("/api")
public class GameController {

    private final GameService gameService;
    private final PairService pairService;
    private final AuthService authService;
    private final UserRepository userRepository;

    public GameController(GameService gameService, PairService pairService,
                          AuthService authService, UserRepository userRepository) {
        this.gameService = gameService;
        this.pairService = pairService;
        this.authService = authService;
        this.userRepository = userRepository;
    }

    @GetMapping("/leaderboard")
    public List<Map<String, Object>> leaderboard(@RequestParam(required = false) String track,
                                                 @RequestParam(required = false) String mode,
                                                 @RequestParam(defaultValue = "20") int limit) {
        return gameService.leaderboard(track, mode, limit).stream().map(r -> {
            // 排行榜按契约额外带 username/nickname，避免前端只能显示 userId
            User u = userRepository.findById(r.getUserId()).orElse(null);
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", r.getId());
            row.put("userId", r.getUserId());
            row.put("username", u == null ? null : u.getUsername());
            row.put("nickname", u == null ? null : u.getNickname());
            row.put("track", r.getTrack());
            row.put("mode", r.getMode());
            row.put("totalMs", r.getTotalMs());
            row.put("bestLapMs", r.getBestLapMs());
            row.put("laps", r.getLaps());
            row.put("topSpeedKph", r.getTopSpeedKph());
            row.put("boostCount", r.getBoostCount());
            row.put("collisions", r.getCollisions());
            row.put("createdAt", r.getCreatedAt());
            return row;
        }).toList();
    }

    @GetMapping("/me/records")
    public List<RaceRecord> myRecords(HttpServletRequest request,
                                      @RequestParam(required = false) String track,
                                      @RequestParam(required = false) String mode,
                                      @RequestParam(defaultValue = "20") int limit) {
        User user = authService.requireUser(request);
        return gameService.myRecords(user, track, mode, limit);
    }

    /**
     * 个人最佳（前端 /api/best 调用）：best 为最小完赛总用时 totalMs，附最快单圈。
     * 无记录时 best / bestLapMs 均为 null，供大厅显示占位符；track 缺省为 aurora。
     */
    @GetMapping("/best")
    public Map<String, Object> best(HttpServletRequest request,
                                    @RequestParam(required = false) String track,
                                    @RequestParam String mode) {
        User user = authService.requireUser(request);
        String trackId = TrackCatalog.resolve(track);
        if (!GameService.MODES.containsKey(mode)) {
            throw ApiException.badRequest("非法竞速赛制: " + mode);
        }
        try {
            RaceRecord record = gameService.personalBest(user.getId(), trackId, mode);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("track", trackId);
            result.put("mode", mode);
            result.put("best", record.getTotalMs());
            result.put("bestLapMs", record.getBestLapMs());
            result.put("laps", record.getLaps());
            return result;
        } catch (ApiException e) {
            // 暂无最佳成绩：Map.of 不接受 null 值，使用可变 Map。
            Map<String, Object> empty = new LinkedHashMap<>();
            empty.put("track", trackId);
            empty.put("mode", mode);
            empty.put("best", null);
            empty.put("bestLapMs", null);
            empty.put("laps", GameService.MODES.get(mode).laps());
            return empty;
        }
    }

    /**
     * v9.1：单机成绩 REST 提交（登录态即可，不依赖手机/WebSocket 网关）。
     * 请求体为 ScoreSubmission 契约：{track?, mode, laps?, totalMs, bestLapMs, topSpeedKph, boostCount, collisions}，
     * track 缺省为 aurora（兼容旧客户端）；laps 仅为兼容旧客户端而接收，服务端按赛制确定圈数、不信任客户端上报。
     * 响应含归一化后的 track/mode、排行榜名次、车队积分与本场/累计/可用成就星星。
     */
    @PostMapping("/scores")
    public Map<String, Object> submitScore(HttpServletRequest request,
                                           @RequestBody(required = false) Map<String, Object> body) {
        User user = authService.requireUser(request);
        if (body == null) {
            throw ApiException.badRequest("请求体不能为空");
        }
        Object rawTrack = body.get("track");
        String track = rawTrack == null ? null : String.valueOf(rawTrack);
        Object rawMode = body.get("mode");
        String mode = rawMode == null ? null : String.valueOf(rawMode);
        long totalMs = longField(body, "totalMs");
        long bestLapMs = longField(body, "bestLapMs");
        int topSpeedKph = intField(body, "topSpeedKph");
        int boostCount = intField(body, "boostCount");
        int collisions = intField(body, "collisions");

        GameService.SubmitResult result = gameService.submitScore(
                user, track, mode, totalMs, bestLapMs, topSpeedKph, boostCount, collisions);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("recordId", result.recordId());
        out.put("track", result.track());
        out.put("mode", mode);
        out.put("stars", result.stars());
        out.put("starsTotal", result.starsTotal());
        out.put("balanceStars", result.balanceStars());
        out.put("best", result.bestTotalMs());
        out.put("bestTotalMs", result.bestTotalMs());
        out.put("bestLapMs", result.bestLapMs());
        out.put("rank", result.rank());
        out.put("pointsAwarded", result.pointsAwarded());
        return out;
    }

    private static long longField(Map<String, Object> body, String key) {
        Object v = body.get(key);
        if (v instanceof Number n) {
            return n.longValue();
        }
        if (v instanceof String s && !s.isBlank()) {
            try {
                return Long.parseLong(s.trim());
            } catch (NumberFormatException ignored) {
                // 落到下方统一报错
            }
        }
        throw ApiException.badRequest(key + " 须为整数");
    }

    private static int intField(Map<String, Object> body, String key) {
        long v = longField(body, key);
        if (v < Integer.MIN_VALUE || v > Integer.MAX_VALUE) {
            throw ApiException.badRequest(key + " 超出整数范围");
        }
        return (int) v;
    }

    /**
     * PC 登录后申请配对码：返回 4 位码与手机手柄页地址，10 分钟有效。
     */
    @PostMapping("/pair")
    public Map<String, Object> pair(HttpServletRequest request) {
        User user = authService.requireUser(request);
        String code = pairService.issueCode(user.getId());
        return Map.of(
                "code", code,
                "controllerUrl", pairService.controllerUrl(request, code),
                "expiresAt", System.currentTimeMillis() + 600_000L);
    }
}
