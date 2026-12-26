package com.snowrush.arena;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.snowrush.common.ApiException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 纯内存房间单测：不启动 Spring，使用可推进时钟验证倒计时、快照、排名、发车与断线处理。
 */
class ArenaServiceTest {

    private final ObjectMapper json = new ObjectMapper();
    private final AtomicLong clock = new AtomicLong(1_000_000L);
    private ArenaService arena;

    @BeforeEach
    void setUp() {
        arena = new ArenaService(json, 3000, 5000, 60_000, clock::get);
    }

    @Test
    void createJoinValidationAndCapacity() {
        var created = arena.createRoom("  极光  飞手  ", 1, 0);
        assertEquals("极光 飞手", self(created).get("name"));
        assertEquals(true, self(created).get("isHost"));
        @SuppressWarnings("unchecked") Map<String, Object> room = (Map<String, Object>) created.get("room");
        String code = (String) room.get("code");
        assertTrue(code.matches("[A-HJ-NP-Z2-9]{6}"), code);
        assertEquals("waiting", room.get("phase"));
        assertFalse((Boolean) room.get("canStart"));
        assertNotNull(self(created).get("token"));

        var joined = arena.joinRoom(code.toLowerCase(), "二号选手");
        assertEquals(code, ((Map<?, ?>) joined.get("room")).get("code"));
        assertEquals(false, self(joined).get("isHost"));
        assertEquals(0, self(created).get("slot"));
        assertEquals(1, self(joined).get("slot"), "第二位选手应获得不同发车格位置");
        assertThrows(ApiException.class, () -> arena.joinRoom(code, "二号选手"));
        assertThrows(ApiException.class, () -> arena.joinRoom(code, "   "));
        assertThrows(ApiException.class, () -> arena.joinRoom("000000", "玩家"));
        assertThrows(ApiException.class, () -> arena.createRoom("玩家", 2, 0));
        assertThrows(ApiException.class, () -> arena.createRoom("玩家", 3, 4));
        assertThrows(ApiException.class, () -> arena.createRoom("一二三四五六七八九十一二三四", 1, 0));
        for (int i = 3; i <= ArenaService.MAX_PLAYERS; i++) arena.joinRoom(code, "选手" + i);
        assertThrows(ApiException.class, () -> arena.joinRoom(code, "第九人"));
    }

    @Test
    void shipSelectionIsWhitelistedPersistedAndBroadcast() throws Exception {
        // 新接口：创建/加入可携带 shipId；未知值回退 feisar，保持旧客户端兼容。
        var created = arena.createRoom("Pilot-A", 1, 0, "aurora", "overtone");
        String code = roomCode(created);
        assertEquals("overtone", self(created).get("shipId"));
        var joined = arena.joinRoom(code.toLowerCase(), "Pilot-B", "xStarFighter");
        assertEquals("xstarfighter", self(joined).get("shipId"));
        var fallback = arena.joinRoom(code, "Pilot-C", "unknown-hull");
        assertEquals("feisar", self(fallback).get("shipId"));
        // 旧重载默认仍为 feisar。
        var legacy = arena.createRoom("Legacy", 1, 0);
        assertEquals("feisar", self(legacy).get("shipId"));
        assertEquals("feisar", self(arena.joinRoom(roomCode(legacy), "Legacy-2")).get("shipId"));

        String hostId = (String) self(created).get("id");
        // 公共房间视图（用于对手渲染）包含每位选手的 shipId。
        JsonNode roomView = json.valueToTree(arena.publicRoom(code));
        assertEquals("overtone", find(roomView.path("room").path("players"), hostId).path("shipId").asText());
        // 候场阶段换船：更新 room_state 广播并回退准备状态。
        FakeChannel hostCh = new FakeChannel();
        arena.attach(code, hostId, (String) self(created).get("token"), hostCh);
        arena.setShip(code, hostId, "ship03");
        JsonNode shipBroadcast = hostCh.lastOfType("room_state");
        assertNotNull(shipBroadcast, "换船后广播 room_state");
        assertEquals("ship03", find(shipBroadcast.path("room").path("players"), hostId).path("shipId").asText());
        JsonNode after = json.valueToTree(arena.publicRoom(code));
        assertEquals("ship03", find(after.path("room").path("players"), hostId).path("shipId").asText());
        assertFalse(find(after.path("room").path("players"), hostId).path("ready").asBoolean());
        // 白名单常量与前端目录保持一致。
        assertEquals(java.util.List.of("feisar", "overtone", "xstarfighter", "fighter", "ship03"), ArenaService.SHIP_IDS);
    }

    @Test
    void sharedClockStartSnapshotsAndFinishOrder() throws Exception {
        var hostSession = arena.createRoom("Host", 1, 0);
        String code = roomCode(hostSession);
        String hostId = (String) self(hostSession).get("id"), hostToken = (String) self(hostSession).get("token");
        var guestSession = arena.joinRoom(code, "Guest");
        String guestId = (String) self(guestSession).get("id"), guestToken = (String) self(guestSession).get("token");
        FakeChannel hostCh = new FakeChannel(), guestCh = new FakeChannel();
        arena.attach(code, hostId, hostToken, hostCh);
        arena.attach(code, guestId, guestToken, guestCh);
        assertEquals("arena_hello", hostCh.nextType(1));

        arena.setPrepared(code, hostId, true); arena.setPrepared(code, guestId, true);
        arena.setReady(code, guestId, true);
        assertThrows(ApiException.class, () -> arena.startRace(code, guestId), "非房主不能发车");
        assertThrows(ApiException.class, () -> arena.startRace(code, hostId), "房主未就绪不能发车");
        arena.setReady(code, hostId, true);
        assertTrue(lastRoom(hostCh).path("room").path("canStart").asBoolean(), "所有人就绪且预热完成才可发车");

        arena.startRace(code, hostId);
        JsonNode started = hostCh.nextOfType("race_started", 1);
        assertNotNull(started);
        long startAt = started.path("startAt").asLong();
        assertEquals(clock.get() + 3000, startAt);
        // Before GO every computer may publish its grid pose so all N ships are
        // drawn during the countdown. Timing/progress fields stay locked.
        clock.set(startAt - 1200);
        guestCh.clear();
        arena.ingestState(code, hostId, json.readTree("{\"seq\":1,\"x\":-2287.4,\"y\":389.5,\"z\":-880.1,\"yaw\":0.01,\"roll\":0,\"speedKph\":777,\"shield\":12,\"lap\":3,\"checkpoint\":3,\"drifting\":true}"));
        JsonNode gridSnap = guestCh.nextOfType("snapshot", 1);
        assertNotNull(gridSnap, "倒计时期间其他电脑也必须收到发车格位置以绘制对手飞船");
        JsonNode hostGrid = find(gridSnap.path("players"), hostId);
        assertEquals(-2287.4, hostGrid.path("x").asDouble(), 0.01);
        assertEquals(389.5, hostGrid.path("y").asDouble(), 0.01);
        assertEquals(-880.1, hostGrid.path("z").asDouble(), 0.01);
        assertEquals(0, hostGrid.path("speedKph").asInt(), "发车前不能预热速度");
        assertEquals(100, hostGrid.path("shield").asInt());
        assertEquals(1, hostGrid.path("lap").asInt(), "发车前不能推进圈数");
        assertEquals(0, hostGrid.path("checkpoint").asInt(), "发车前不能推进检查点");
        assertEquals("racing", hostGrid.path("status").asText());
        arena.tick(startAt - 1);
        assertEquals("countdown", arena.publicRoom(code).get("room") instanceof Map<?, ?> m ? m.get("phase") : null);
        arena.tick(startAt);
        assertNotNull(hostCh.nextOfType("race_live", 1));
        assertEquals("racing", ((Map<?, ?>) arena.publicRoom(code).get("room")).get("phase"));

        // State from before GO is dropped; later states are clamped / whitelisted.
        clock.set(startAt + 500);
        guestCh.clear();
        arena.ingestState(code, guestId, json.readTree("{\"seq\":1,\"x\":100,\"y\":410,\"z\":-300,\"yaw\":0.5,\"roll\":0.2,\"speedKph\":9999,\"shield\":120,\"lap\":1,\"checkpoint\":99,\"token\":\"steal-me\"}"));
        JsonNode snap = guestCh.nextOfType("snapshot", 1);
        assertNotNull(snap);
        assertFalse(snap.toString().contains("steal-me"), "客户端附加字段绝不能广播");
        JsonNode gp = find(snap.path("players"), guestId);
        assertEquals(1000, gp.path("speedKph").asInt(), "速度钳制到 1000");
        assertEquals(100, gp.path("shield").asInt());
        assertEquals(3, gp.path("checkpoint").asInt(), "检查点进度钳制为 0..3");
        assertEquals(100.0, gp.path("x").asDouble());
        // Older seq ignored.
        guestCh.clear();
        arena.ingestState(code, guestId, json.readTree("{\"seq\":1,\"x\":-999}")); // throttle: force snapshot maybe dropped
        clock.addAndGet(60);
        hostCh.clear();
        arena.ingestState(code, hostId, json.readTree("{\"seq\":5,\"x\":-2200,\"y\":390,\"z\":-600,\"yaw\":0,\"roll\":0,\"speedKph\":200,\"shield\":95,\"lap\":1,\"checkpoint\":1}"));
        JsonNode snap2 = hostCh.nextOfType("snapshot", 1);
        assertNotNull(snap2);
        assertEquals(100.0, find(snap2.path("players"), guestId).path("x").asDouble(), "旧 seq 不应覆盖新状态");

        // Finish: reported time is capped by the server-observed elapsed time.
        clock.set(startAt + 26_000);
        guestCh.clear();
        arena.finish(code, guestId, json.readTree("{\"totalMs\":25500,\"bestLapMs\":25500,\"topSpeedKph\":650,\"collisions\":2,\"lapTimesMs\":[25400]}"));
        JsonNode interim = hostCh.nextOfType("snapshot", 1);
        assertNotNull(interim);
        JsonNode guestFinished = find(interim.path("players"), guestId);
        assertEquals("finished", guestFinished.path("status").asText());
        assertEquals(25500, guestFinished.path("totalMs").asLong());
        assertEquals(1, guestFinished.path("rank").asInt());
        // Host cannot claim an earlier finish than server clock permits.
        clock.set(startAt + 28_500);
        arena.finish(code, hostId, json.readTree("{\"totalMs\":30000,\"bestLapMs\":1,\"topSpeedKph\":610,\"collisions\":1}"));
        JsonNode finished = hostCh.nextOfType("race_finished", 1);
        assertNotNull(finished);
        assertEquals("Guest", finished.path("results").get(0).path("name").asText());
        assertEquals(25500, finished.path("results").get(0).path("totalMs").asLong());
        assertEquals("Host", finished.path("results").get(1).path("name").asText());
        assertEquals(28_500, finished.path("results").get(1).path("totalMs").asLong(), "以服务器 elapsed 封顶");
        assertEquals(1, finished.path("results").get(0).path("rank").asInt());
        assertEquals(2, finished.path("results").get(1).path("rank").asInt());
        assertDoesNotThrow(() -> arena.retire(code, hostId, "LATE"), "结算后的迟到 DNF 应被静默忽略");

        // Rematch is host-only and resets the lobby for a fresh race.
        assertDoesNotThrow(() -> arena.rematch(code, hostId));
        assertEquals("waiting", ((Map<?, ?>) arena.publicRoom(code).get("room")).get("phase"));
        arena.setReady(code, hostId, true); // not prepared after reset -> must NOT be ready
        assertFalse(lastRoom(guestCh).path("room").path("players").get(0).path("ready").asBoolean());
    }

    @Test
    void rejectsImplausibleFinishAndHandlesRetire() throws Exception {
        var hostSession = arena.createRoom("Host", 1, 0);
        String code = roomCode(hostSession);
        String hostId = (String) self(hostSession).get("id"), hostToken = (String) self(hostSession).get("token");
        var guestSession = arena.joinRoom(code, "Guest");
        String guestId = (String) self(guestSession).get("id"), guestToken = (String) self(guestSession).get("token");
        FakeChannel hostCh = new FakeChannel(), guestCh = new FakeChannel();
        arena.attach(code, hostId, hostToken, hostCh); arena.attach(code, guestId, guestToken, guestCh);
        arena.setPrepared(code, hostId, true); arena.setPrepared(code, guestId, true);
        arena.setReady(code, hostId, true); arena.setReady(code, guestId, true);
        arena.startRace(code, hostId);
        long startAt = ((Number) ((Map<?, ?>) arena.publicRoom(code).get("room")).get("startAt")).longValue();
        arena.tick(startAt);
        clock.set(startAt + 30_000);
        assertThrows(ApiException.class, () -> arena.finish(code, hostId, json.readTree("{\"totalMs\":999000}")));
        assertThrows(ApiException.class, () -> arena.finish(code, hostId, json.readTree("{\"totalMs\":10}")));
        arena.retire(code, guestId, "SHIELD");
        clock.set(startAt + 32_000);
        arena.finish(code, hostId, json.readTree("{\"totalMs\":31900,\"bestLapMs\":31900}"));
        JsonNode result = guestCh.nextOfType("race_finished", 1);
        assertNotNull(result);
        assertEquals("Host", result.path("results").get(0).path("name").asText());
        assertEquals("dnf", result.path("results").get(1).path("status").asText());
    }

    @Test
    void disconnectGraceHostMigrationAndReconnectToken() throws Exception {
        var hostSession = arena.createRoom("Host", 1, 0);
        String code = roomCode(hostSession);
        String hostId = (String) self(hostSession).get("id"), hostToken = (String) self(hostSession).get("token");
        var guestSession = arena.joinRoom(code, "Guest");
        String guestId = (String) self(guestSession).get("id"), guestToken = (String) self(guestSession).get("token");
        FakeChannel hostCh = new FakeChannel(), guestCh = new FakeChannel();
        arena.attach(code, hostId, hostToken, hostCh); arena.attach(code, guestId, guestToken, guestCh);

        assertThrows(ApiException.class, () -> arena.attach(code, guestId, "bad-token", new FakeChannel()));
        arena.detach(code, hostId, hostCh);
        JsonNode last = lastRoom(guestCh);
        assertNotNull(last);
        assertEquals(guestId, last.path("room").path("hostId").asText(), "房主离开后应迁移给在线选手");
        assertEquals(false, last.path("room").path("players").get(0).path("connected").asBoolean());

        arena.setPrepared(code, guestId, true); arena.setPrepared(code, guestId, true);
        // Reconnect host with correct token; old channel was detached cleanly.
        FakeChannel host2 = new FakeChannel();
        arena.attach(code, hostId, hostToken, host2);
        assertEquals("arena_hello", host2.nextType(1));
        assertEquals(guestId, lastRoom(host2).path("room").path("hostId").asText(), "重连不会抢回已迁移的房主");

        arena.setPrepared(code, guestId, true); arena.setPrepared(code, hostId, true);
        arena.setReady(code, guestId, true); arena.setReady(code, hostId, true);
        arena.startRace(code, guestId);
        long startAt = clock.get() + 3000;
        arena.tick(startAt);
        clock.set(startAt + 1000);
        arena.detach(code, guestId, guestCh);
        arena.tick(startAt + 1000 + 4999);
        JsonNode inspected = json.valueToTree(arena.publicRoom(code));
        assertEquals("racing", find(inspected.path("room").path("players"), guestId).path("status").asText());
        host2.clear();
        arena.tick(startAt + 1000 + 5000);
        JsonNode snap = host2.nextOfType("snapshot", 1);
        assertNotNull(snap);
        // guest is now DNF; host is the only active racer
        boolean found = false;
        for (JsonNode p : snap.path("players")) {
            if (guestId.equals(p.path("id").asText())) {
                assertEquals("dnf", p.path("status").asText());
                assertEquals("DISCONNECTED", p.path("finishReason").asText());
                found = true;
            }
        }
        assertTrue(found);
    }

    @Test
    void leaveRematchAndIdleCleanup() {
        var hostSession = arena.createRoom("Solo", 3, 1);
        String code = roomCode(hostSession);
        String id = (String) self(hostSession).get("id"), token = (String) self(hostSession).get("token");
        FakeChannel ch = new FakeChannel();
        arena.attach(code, id, token, ch);
        assertEquals(1, arena.roomCount());
        arena.leave(code, id);
        assertEquals(0, arena.roomCount(), "最后一名选手主动退出后房间移除");
        assertTrue(ch.closed);
        var again = arena.createRoom("Leaver", 1, 0);
        String code2 = roomCode(again);
        String id2 = (String) self(again).get("id");
        clock.addAndGet(3 * 60 * 60 * 1000L);
        arena.tick(clock.get());
        assertEquals(0, arena.roomCount(), "长时间空置/超龄房间会被清理");
        assertNotNull(code2);
    }

    @Test
    void controllerPairingIsBoundToOneComputerAndInputsStayOnThatPc() throws Exception {
        var hostSession = arena.createRoom("PC-Host", 1, 0);
        String code = roomCode(hostSession);
        String hostId = (String) self(hostSession).get("id"), hostToken = (String) self(hostSession).get("token");
        var guestSession = arena.joinRoom(code, "PC-Guest");
        String guestId = (String) self(guestSession).get("id"), guestToken = (String) self(guestSession).get("token");
        FakeChannel hostPc = new FakeChannel(), guestPc = new FakeChannel();
        arena.attach(code, hostId, hostToken, hostPc);
        arena.attach(code, guestId, guestToken, guestPc);
        hostPc.clear(); guestPc.clear();

        assertThrows(ApiException.class, () -> arena.issueControllerCode(code, hostId, "wrong-token"));
        assertThrows(ApiException.class, () -> arena.issueControllerCode(code, guestId, hostToken));
        Map<String, Object> pair = arena.issueControllerCode(code, hostId, hostToken);
        String pairCode = (String) pair.get("code");
        assertTrue(pairCode.matches("[1-4][0-9]{3}"), "Arena 手柄码独占 1000–4999 段: " + pairCode);
        assertTrue(((Number) pair.get("expiresAt")).longValue() > clock.get());
        assertThrows(ApiException.class, () -> arena.bindController("0000", new FakeChannel()), "未签发的手柄码不能绑定");

        FakeChannel hostPhone = new FakeChannel(), guestPhone = new FakeChannel();
        Map<String, Object> bound = arena.bindController(pairCode, hostPhone);
        assertEquals(hostId, bound.get("playerId"));
        assertEquals(true, hostPc.nextOfType("controller_status", 1).path("connected").asBoolean());
        assertTrue(((Map<?, ?>) arena.publicRoom(code).get("room")).get("players") instanceof java.util.List<?> rows
                && rows.stream().anyMatch(r -> hostId.equals(((Map<?, ?>) r).get("id")) && Boolean.TRUE.equals(((Map<?, ?>) r).get("controllerConnected"))));
        assertThrows(ApiException.class, () -> arena.issueControllerCode(code, guestId, hostToken + "x"));

        // The guest's phone code/code from another seat cannot secretly bind host; issue guest's own.
        String guestCode = (String) arena.issueControllerCode(code, guestId, guestToken).get("code");
        arena.bindController(guestCode, guestPhone);
        assertNotEquals(pairCode, guestCode);

        hostPc.clear(); guestPc.clear();
        JsonNode phoneInput = json.readTree("{\"type\":\"input\",\"seq\":7,\"steer\":-4,\"throttle\":7,\"brake\":-3,\"airbrake\":9,\"drift\":0.75,\"evil\":\"drop\"}");
        assertTrue(arena.forwardControllerInput(hostPhone, phoneInput));
        JsonNode received = hostPc.nextOfType("controller_input", 1);
        assertNotNull(received, "手机手柄输入必须送达它绑定的那台电脑");
        assertEquals(-1.0, received.path("steer").asDouble());
        assertEquals(1.0, received.path("throttle").asDouble());
        assertEquals(0.0, received.path("brake").asDouble());
        assertEquals(1.0, received.path("airbrake").asDouble());
        assertEquals(0.75, received.path("drift").asDouble());
        assertFalse(received.toString().contains("evil"));
        assertNull(guestPc.nextOfType("controller_input", 1), "另一台电脑绝不能收到不属于它的手机输入");

        // Telemetry directions: only this PC's bound phone receives its own readout.
        hostPhone.clear(); guestPhone.clear();
        arena.ingestTelemetry(code, hostId, json.readTree("{\"type\":\"telemetry\",\"phase\":\"racing\",\"lap\":1,\"maxLaps\":1,\"speed\":432,\"shield\":93,\"driftActive\":true,\"driftCharge\":0.4,\"impact\":true,\"impactId\":3,\"intensity\":1,\"evil\":\"no\"}"));
        JsonNode readout = hostPhone.nextOfType("race_state", 1);
        assertNotNull(readout);
        assertEquals(432, readout.path("speed").asInt());
        assertEquals(93, readout.path("shield").asInt());
        assertTrue(readout.path("impact").asBoolean());
        assertFalse(readout.toString().contains("no"));
        assertNull(guestPhone.nextOfType("race_state", 1));

        // Disconnect retains the code for automatic reconnect, clears the PC badge meanwhile.
        arena.detachController(hostPhone);
        assertFalse(hostPc.nextOfType("controller_status", 1).path("connected").asBoolean());
        FakeChannel hostPhoneAgain = new FakeChannel();
        assertEquals(hostId, arena.bindController(pairCode, hostPhoneAgain).get("playerId"));
        assertTrue(hostPc.nextOfType("controller_status", 1).path("connected").asBoolean());

        // Refresh replaces the old code and closes the old phone channel.
        Map<String, Object> refreshed = arena.issueControllerCode(code, hostId, hostToken);
        String newCode = (String) refreshed.get("code");
        assertNotEquals(pairCode, newCode);
        assertTrue(hostPhoneAgain.closed, "刷新配对码后旧手机通道应关闭");
        assertFalse(arena.forwardControllerInput(hostPhoneAgain, phoneInput), "已撤销的手机通道不再转发");
        assertThrows(ApiException.class, () -> arena.bindController(pairCode, new FakeChannel()));
        FakeChannel hostPhone3 = new FakeChannel();
        assertEquals(hostId, arena.bindController(newCode, hostPhone3).get("playerId"));

        // Leaving the PC seat also revokes its phone controller.
        arena.leave(code, hostId);
        assertTrue(hostPhone3.closed);
        assertFalse(arena.isArenaController(hostPhone3));
    }

    @Test
    void v8TrackSelectionIsStoredAndBroadcastWithTheRoom() throws Exception {
        var hostSession = arena.createRoom("Host", 1, 0, "NEON", "feisar");
        String code = roomCode(hostSession);
        @SuppressWarnings("unchecked") Map<String, Object> room = (Map<String, Object>) hostSession.get("room");
        assertEquals("neon", room.get("trackId"), "赛道 id 统一归一化为小写并写入房间视图");
        String hostId = (String) self(hostSession).get("id"), hostToken = (String) self(hostSession).get("token");
        var guestSession = arena.joinRoom(code, "Guest");
        assertEquals("neon", ((Map<?, ?>) guestSession.get("room")).get("trackId"), "加入者继承房间赛道");
        String guestId = (String) self(guestSession).get("id"), guestToken = (String) self(guestSession).get("token");

        FakeChannel hostCh = new FakeChannel(), guestCh = new FakeChannel();
        arena.attach(code, hostId, hostToken, hostCh);
        arena.attach(code, guestId, guestToken, guestCh);
        arena.setPrepared(code, hostId, true); arena.setPrepared(code, guestId, true);
        arena.setReady(code, hostId, true); arena.setReady(code, guestId, true);
        arena.startRace(code, hostId);
        JsonNode started = hostCh.nextOfType("race_started", 1);
        assertNotNull(started);
        assertEquals("neon", started.path("trackId").asText(), "发车消息必须携带房间赛道");
        assertEquals("neon", started.path("room").path("trackId").asText());

        for (String id : new String[]{"aurora", "magma", "neon", "cryo", "solar"}) {
            assertEquals(id, ((Map<?, ?>) arena.createRoom("P-" + id, 1, 0, id, "feisar").get("room")).get("trackId"));
        }
        assertEquals("aurora", ((Map<?, ?>) arena.createRoom("Default", 1, 0).get("room")).get("trackId"), "旧 3 参入口默认 aurora");
        assertEquals("aurora", ArenaService.normalizeTrackId("   "), "空值回退默认赛道");
        assertThrows(ApiException.class, () -> arena.createRoom("Bad", 1, 0, "unknown", "feisar"), "未知赛道必须被拒绝");
        assertThrows(ApiException.class, () -> arena.createRoom("Bad", 1, 0, "aurora;drop", "feisar"), "非法字符不得进入房间状态");
    }

    @Test
    void v10ItemActionsMissileTargetsNearestAheadAndMineHitsTrailingRacer() throws Exception {
        var hostSession = arena.createRoom("ItemHost", 1, 0, "neon", "feisar");
        String code = roomCode(hostSession);
        String hostId = (String) self(hostSession).get("id"), hostToken = (String) self(hostSession).get("token");
        var guestSession = arena.joinRoom(code, "ItemGuest");
        String guestId = (String) self(guestSession).get("id"), guestToken = (String) self(guestSession).get("token");
        var thirdSession = arena.joinRoom(code, "ItemThird");
        String thirdId = (String) self(thirdSession).get("id"), thirdToken = (String) self(thirdSession).get("token");
        FakeChannel hostCh = new FakeChannel(), guestCh = new FakeChannel(), thirdCh = new FakeChannel();
        arena.attach(code, hostId, hostToken, hostCh);
        arena.attach(code, guestId, guestToken, guestCh);
        arena.attach(code, thirdId, thirdToken, thirdCh);
        for (String id : new String[]{hostId, guestId, thirdId}) {
            arena.setPrepared(code, id, true);
            arena.setReady(code, id, true);
        }
        arena.startRace(code, hostId);
        JsonNode started = hostCh.nextOfType("race_started", 1);
        assertNotNull(started);
        long startAt = started.path("startAt").asLong();
        clock.set(startAt);
        arena.tick(startAt);
        clock.set(startAt + 800);
        hostCh.clear(); guestCh.clear(); thirdCh.clear();
        // 连续路线进度：host 0.10 < guest 0.20 < third 0.30（第三位最远，导弹应选最近的前车 guest）。
        arena.ingestState(code, hostId, json.readTree("{\"seq\":1,\"x\":0,\"y\":30,\"z\":0,\"speedKph\":300,\"lap\":1,\"checkpoint\":0,\"progress\":0.10}"));
        arena.ingestState(code, guestId, json.readTree("{\"seq\":1,\"x\":100,\"y\":30,\"z\":0,\"speedKph\":320,\"lap\":1,\"checkpoint\":0,\"progress\":0.20}"));
        arena.ingestState(code, thirdId, json.readTree("{\"seq\":1,\"x\":0,\"y\":30,\"z\":0,\"speedKph\":330,\"lap\":1,\"checkpoint\":0,\"progress\":0.30}"));
        hostCh.clear(); guestCh.clear(); thirdCh.clear();

        arena.useItem(code, hostId, json.readTree("{\"item\":\"missile\"}"));
        JsonNode hitHost = hostCh.nextOfType("item_event", 1);
        assertNotNull(hitHost, "释放者需要收到导弹事件以播放命中反馈");
        assertEquals("missile-hit", hitHost.path("kind").asText());
        assertEquals("missile", hitHost.path("item").asText());
        assertEquals(hostId, hitHost.path("actorId").asText());
        assertEquals(guestId, hitHost.path("targetId").asText(), "应命中前方最近的 guest 而不是更远的 third");
        JsonNode hitGuest = guestCh.nextOfType("item_event", 1);
        assertNotNull(hitGuest, "被瞄准的 guest 必须收到命中事件");
        assertEquals("missile-hit", hitGuest.path("kind").asText());
        assertEquals(guestId, hitGuest.path("targetId").asText());
        JsonNode hitThirdView = thirdCh.nextOfType("item_event", 1);
        assertNotNull(hitThirdView, "其他选手也收到广播以便显示战况");
        assertEquals(guestId, hitThirdView.path("targetId").asText());
        // 冷却期内的重复上报被忽略。
        hostCh.clear();
        arena.useItem(code, hostId, json.readTree("{\"item\":\"missile\"}"));
        assertNull(hostCh.nextOfType("item_event", 1), "冷却期间重复道具指令不得刷屏");

        // 第二名 guest 在 (100,0) 布设地雷；第三名从 (0,0) 移动到 (200,0) 的线段经过雷区触发。
        guestCh.clear(); thirdCh.clear(); hostCh.clear();
        arena.useItem(code, guestId, json.readTree("{\"item\":\"mine\",\"x\":100,\"y\":30,\"z\":0}"));
        JsonNode placed = thirdCh.nextOfType("item_event", 1);
        assertNotNull(placed);
        assertEquals("trap-placed", placed.path("kind").asText());
        assertEquals("mine", placed.path("item").asText());
        String trapId = placed.path("trapId").asText();
        assertFalse(trapId.isBlank());
        guestCh.clear(); thirdCh.clear(); hostCh.clear();
        clock.set(startAt + 1000);
        arena.ingestState(code, thirdId, json.readTree("{\"seq\":2,\"x\":200,\"y\":30,\"z\":0,\"speedKph\":330,\"lap\":1,\"checkpoint\":0,\"progress\":0.36}"));
        JsonNode boom = thirdCh.nextOfType("item_event", 1);
        assertNotNull(boom, "第三名穿越雷区应触发 mine-hit");
        assertEquals("mine-hit", boom.path("kind").asText());
        assertEquals(trapId, boom.path("trapId").asText());
        assertEquals(guestId, boom.path("actorId").asText());
        assertEquals(thirdId, boom.path("targetId").asText());
        JsonNode boomAtOwner = guestCh.nextOfType("item_event", 1);
        assertNotNull(boomAtOwner, "布雷者应收到命中播报");
        assertEquals("mine-hit", boomAtOwner.path("kind").asText());
        // 同一颗雷只触发一次，后续状态不再产生该 trapId 的命中。
        thirdCh.clear();
        arena.ingestState(code, thirdId, json.readTree("{\"seq\":3,\"x\":210,\"y\":30,\"z\":0,\"speedKph\":300,\"lap\":1,\"checkpoint\":0,\"progress\":0.38}"));
        JsonNode again = thirdCh.nextOfType("item_event", 1);
        assertNull(again, "已触发的地雷必须从房间移除");
        // 非法道具类型与比赛外的释放均静默忽略（不抛异常、不广播）。
        hostCh.clear();
        arena.useItem(code, hostId, json.readTree("{\"item\":\"nitro\"}"));
        arena.useItem(code, hostId, json.readTree("{\"item\":\"unknown\"}"));
        assertNull(hostCh.nextOfType("item_event", 1));
    }

    private static Map<?, ?> self(Map<String, Object> session) { return (Map<?, ?>) session.get("player"); }
    private static String roomCode(Map<String, Object> session) { return (String) ((Map<?, ?>) session.get("room")).get("code"); }
    private static JsonNode lastRoom(FakeChannel ch) throws InterruptedException { return ch.lastOfType("room_state"); }
    private static JsonNode find(JsonNode array, String id) {
        for (JsonNode n : array) if (id.equals(n.path("id").asText())) return n;
        return jsonMissing();
    }
    private static JsonNode jsonMissing() { return new ObjectMapper().missingNode(); }

    static class FakeChannel implements ArenaService.ClientChannel {
        final BlockingQueue<String> texts = new LinkedBlockingQueue<>();
        final ObjectMapper mapper = new ObjectMapper();
        volatile boolean closed;
        @Override public void sendText(String text) { texts.add(text); }
        @Override public void close() { closed = true; }
        void clear() { texts.clear(); }
        String nextType(long seconds) throws InterruptedException {
            String s = texts.poll(seconds, TimeUnit.SECONDS);
            return s == null ? null : read(s).path("type").asText();
        }
        JsonNode nextOfType(String type, long seconds) throws InterruptedException {
            long deadline = System.currentTimeMillis() + seconds * 1000;
            while (System.currentTimeMillis() < deadline) {
                String s = texts.poll(100, TimeUnit.MILLISECONDS);
                if (s == null) continue;
                JsonNode n = read(s);
                if (type.equals(n.path("type").asText())) return n;
            }
            return null;
        }
        JsonNode lastOfType(String type) throws InterruptedException {
            // All sends are synchronous, so after the current call the newest
            // matching room_state is already queued.
            JsonNode last = null;
            String s;
            while ((s = texts.poll()) != null) {
                JsonNode n = read(s);
                if (type.equals(n.path("type").asText())) last = n;
            }
            return last;
        }
        private JsonNode read(String s) {
            try { return mapper.readTree(s); }
            catch (Exception e) { throw new IllegalStateException(e); }
        }
    }
}
