package com.snowrush.arena;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.snowrush.common.ApiException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;

/**
 * HexRush v7 同场联机竞速（内存房间）。
 *
 * <p>手机无需注册账号：房主创建 6 位房间码，其他手机输入房间码加入。服务端是房间状态、
 * 倒计时、检查点进度、完赛名次与结算的权威来源；各手机在本地运行同一份 HexGL 模拟并
 * 上报经过白名单裁剪的位置/遥测，服务端广播约 15–20 Hz 的快照供对手船、全局地图和排名
 * 使用。这里不宣称具备防作弊级服务端物理模拟——它是局域网/课程演示用的可信客户端模型。</p>
 *
 * <p>所有房间修改都在对应的 {@link Room} 监视器内完成，回调通过 Netty Channel 非阻塞写出。</p>
 */
@Service
public class ArenaService {

    private static final Logger log = LoggerFactory.getLogger(ArenaService.class);
    public static final int MAX_PLAYERS = 8;
    public static final int CHECKPOINT_COUNT = 3;
    /** v8 五条预烘焙赛道包（与 client/public/hexgl/data/track-packs.js 同源）。 */
    public static final String DEFAULT_TRACK_ID = "aurora";
    private static final Set<String> TRACK_IDS = Set.of("aurora", "magma", "neon", "cryo", "solar");
    private static final int CODE_LENGTH = 6;
    private static final String CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final String[] COLORS = {
            "#39f3d2", "#59b9ff", "#ffb454", "#ff6b9e",
            "#b79aff", "#a5f36a", "#ff845e", "#f5e9c8"
    };
    private static final long SNAPSHOT_INTERVAL_MS = 50L;
    private static final long IDLE_ROOM_MS = 30 * 60 * 1000L;
    private static final long EMPTY_ROOM_GRACE_MS = 120_000L;
    /** 电脑端为一部手机签发的体感手柄配对码有效期（绑定后每次输入会续期）。 */
    static final long CONTROLLER_CODE_TTL_MS = 10 * 60 * 1000L;
    private static final int CONTROLLER_CODE_BASE = 1000;
    private static final int CONTROLLER_CODE_SPAN = 4000;
    /** v10 联机道具：只有需要服务端裁决的导弹/地雷上报；氮气/护盾是本地即时效果。 */
    private static final Set<String> ARENA_ITEM_IDS = Set.of("missile", "mine");
    private static final int MAX_TRAPS = 24;
    private static final long TRAP_TTL_MS = 45_000L;
    private static final long ITEM_COOLDOWN_MS = 650L;
    private static final double TRAP_HIT_RADIUS = 18.0;

    private final ObjectMapper json;
    private final long countdownMs;
    private final long disconnectGraceMs;
    private final long maxRaceMs;
    private final LongSupplier clock;
    private final SecureRandom random = new SecureRandom();
    private final Map<String, Room> rooms = new ConcurrentHashMap<>();
    private final Map<String, ControllerLink> controllerLinks = new ConcurrentHashMap<>();
    private final Map<ClientChannel, ControllerLink> controllerChannels = new ConcurrentHashMap<>();

    @Autowired
    public ArenaService(ObjectMapper json,
                        @Value("${snowrush.arena.countdown-ms:6500}") long countdownMs,
                        @Value("${snowrush.arena.disconnect-grace-ms:15000}") long disconnectGraceMs,
                        @Value("${snowrush.arena.max-race-ms:600000}") long maxRaceMs) {
        this(json, countdownMs, disconnectGraceMs, maxRaceMs, System::currentTimeMillis);
    }

    /** 可注入时钟的构造器，供纯 JUnit 测试推进倒计时与断线宽限。 */
    public ArenaService(ObjectMapper json, long countdownMs, long disconnectGraceMs,
                        long maxRaceMs, LongSupplier clock) {
        this.json = Objects.requireNonNull(json);
        this.countdownMs = Math.max(200L, countdownMs);
        this.disconnectGraceMs = Math.max(1000L, disconnectGraceMs);
        this.maxRaceMs = Math.max(10_000L, maxRaceMs);
        this.clock = Objects.requireNonNull(clock);
    }

    /** 网关通道的最小抽象；Netty Handler 用 Channel 包装实现。 */
    public interface ClientChannel {
        void sendText(String text);
        void close();
    }

    public enum Phase { WAITING, COUNTDOWN, RACING, FINISHED }

    static final class Player {
        final String id;
        final String name;
        final String color;
        final String token;
        ClientChannel channel;
        boolean connected;
        boolean ready;
        boolean prepared;
        long disconnectedAt;
        String status = "waiting";
        int slot = -1;
        /** 选手选择的飞船外观 ID（只影响视觉模型，不影响物理/操控参数）。 */
        String shipId = "feisar";
        long seq = -1;
        double x, y, z, yaw, roll;
        int speedKph, shield = 100, lap = 1, checkpoint;
        boolean drifting;
        /** 客户端上报的连续路线进度（圈数+圈内小数），辅助联机导弹选择前方最近目标。 */
        double progress;
        long nextItemAt;
        String controllerCode;
        boolean controllerConnected;
        Long totalMs, bestLapMs, topSpeedKph, collisions;
        String finishReason;
        long finishAt;
        long updatedAt;
        List<Long> lapTimesMs = List.of();

        Player(String id, String name, String color, String token) {
            this.id = id;
            this.name = name;
            this.color = color;
            this.token = token;
        }

        void resetRaceState() {
            status = "racing";
            seq = -1;
            x = y = z = yaw = roll = 0;
            speedKph = 0; shield = 100; lap = 1; checkpoint = 0; drifting = false;
            progress = 0; nextItemAt = 0;
            totalMs = null; bestLapMs = null; topSpeedKph = null; collisions = null;
            finishReason = null; finishAt = 0; lapTimesMs = List.of();
        }

        void resetLobbyState() {
            status = "waiting";
            seq = -1; x = y = z = yaw = roll = 0;
            speedKph = 0; shield = 100; lap = 1; checkpoint = 0; drifting = false;
            progress = 0; nextItemAt = 0;
            totalMs = null; bestLapMs = null; topSpeedKph = null; collisions = null;
            finishReason = null; finishAt = 0; lapTimesMs = List.of();
            ready = false;
            prepared = false;
        }
    }

    static final class Room {
        final String code;
        final int laps;
        final int difficulty;
        final String trackId;
        final long createdAt;
        long updatedAt;
        String hostId;
        Phase phase = Phase.WAITING;
        long startAt;
        String raceId;
        long lastSnapshotAt;
        long finishedAt;
        final List<Trap> traps = new ArrayList<>();
        final LinkedHashMap<String, Player> players = new LinkedHashMap<>();
        List<Map<String, Object>> results = List.of();

        Room(String code, int laps, int difficulty, String trackId, long createdAt) {
            this.code = code;
            this.laps = laps;
            this.difficulty = difficulty;
            this.trackId = trackId;
            this.createdAt = this.updatedAt = createdAt;
        }
    }

    /** 联机道具地雷（服务端保存位置，其他选手的线段轨迹与之相交即触发）。 */
    static final class Trap {
        final String id, ownerId, ownerName;
        final double x, y, z;
        final long createdAt;

        Trap(String id, String ownerId, String ownerName, double x, double y, double z, long createdAt) {
            this.id = id;
            this.ownerId = ownerId;
            this.ownerName = ownerName;
            this.x = x; this.y = y; this.z = z; this.createdAt = createdAt;
        }
    }

    /** 一部手机手柄与房间内某台电脑（选手）的绑定；输入只转发到该电脑。 */
    static final class ControllerLink {
        final String code;
        final String roomCode;
        final String playerId;
        long expiresAt;
        ClientChannel controller;

        ControllerLink(String code, String roomCode, String playerId, long expiresAt) {
            this.code = code;
            this.roomCode = roomCode;
            this.playerId = playerId;
            this.expiresAt = expiresAt;
        }
    }

    // ------------------------------------------------------------------ REST

    /** 可选飞船 ID 白名单，与前端 ship-catalog 和 HexGL 运行时注册表保持一致。 */
    public static final List<String> SHIP_IDS = List.of("feisar", "overtone", "xstarfighter", "fighter", "ship03");

    /** 旧客户端或未知值回退到原 Feisar，保证协议向后兼容。 */
    public static String normalizeShipId(String raw) {
        if (raw == null) return "feisar";
        String s = raw.trim().toLowerCase(Locale.ROOT);
        return SHIP_IDS.contains(s) ? s : "feisar";
    }

    public Map<String, Object> createRoom(String rawName, int laps, int difficulty) {
        return createRoom(rawName, laps, difficulty, DEFAULT_TRACK_ID, "feisar");
    }

    public Map<String, Object> createRoom(String rawName, int laps, int difficulty, String rawTrackId, String rawShipId) {
        String name = normalizeName(rawName);
        if (laps != 1 && laps != 3) throw ApiException.badRequest("圈数仅支持 1 圈冲刺或 3 圈正赛");
        if (difficulty != 0 && difficulty != 1) throw ApiException.badRequest("车辆调校仅支持 0（新秀）或 1（专业）");
        String trackId = normalizeTrackId(rawTrackId);
        long now = clock.getAsLong();
        String code;
        int attempts = 0;
        do {
            code = randomCode();
            attempts++;
        } while (rooms.containsKey(code) && attempts < 200);
        if (rooms.containsKey(code)) throw ApiException.conflict("暂时无法分配房间，请重试");
        Room room = new Room(code, laps, difficulty, trackId, now);
        Player host = newPlayer(name, COLORS[0], normalizeShipId(rawShipId));
        host.slot = 0;
        room.hostId = host.id;
        room.players.put(host.id, host);
        rooms.put(code, room);
        log.info("联机房间 {} 已创建：{}，{} 圈，调校 {}，赛道 {}，飞船 {}", code, name, laps, difficulty, trackId, host.shipId);
        return sessionPayload(room, host, now);
    }

    /** 五条 v8 赛道包 id；未知值回退默认，显式非法值直接拒绝。 */
    static String normalizeTrackId(String raw) {
        if (raw == null || raw.isBlank()) return DEFAULT_TRACK_ID;
        String id = raw.trim().toLowerCase(Locale.ROOT);
        if (!TRACK_IDS.contains(id)) {
            throw ApiException.badRequest("赛道仅支持 aurora、magma、neon、cryo 或 solar");
        }
        return id;
    }

    public Map<String, Object> joinRoom(String rawCode, String rawName) {
        return joinRoom(rawCode, rawName, "feisar");
    }

    public Map<String, Object> joinRoom(String rawCode, String rawName, String rawShipId) {
        String code = normalizeCode(rawCode);
        String name = normalizeName(rawName);
        Room room = requireRoom(code);
        long now = clock.getAsLong();
        synchronized (room) {
            if (room.phase != Phase.WAITING) {
                throw ApiException.conflict("比赛已开始，暂不接受新选手；请等待下一局");
            }
            if (room.players.size() >= MAX_PLAYERS) throw ApiException.conflict("房间已满（最多 8 人）");
            for (Player p : room.players.values()) {
                if (p.name.equalsIgnoreCase(name)) throw ApiException.conflict("这个昵称已被占用，请换一个");
            }
            Player player = newPlayer(name, pickColor(room), normalizeShipId(rawShipId));
            player.slot = firstFreeSlot(room);
            room.players.put(player.id, player);
            room.updatedAt = now;
            Map<String, Object> payload = sessionPayload(room, player, now);
            broadcastRoom(room, now);
            log.info("房间 {} 加入选手 {}（{} 人，飞船 {}）", code, name, room.players.size(), player.shipId);
            return payload;
        }
    }

    public Map<String, Object> publicRoom(String rawCode) {
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("serverNow", now);
            out.put("room", publicRoomView(room, now));
            return out;
        }
    }

    public int roomCount() {
        return rooms.size();
    }

    /**
     * 电脑竞速端为自己申请一个 4 位手柄配对码。手机只负责把陀螺仪/按键输入
     * 发到这个座位对应的电脑，不接收也不渲染比赛画面。
     */
    public Map<String, Object> issueControllerCode(String rawCode, String playerId, String token) {
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Player player = playerId == null ? null : room.players.get(playerId);
            if (player == null || !constantTimeEquals(player.token, token)) {
                throw ApiException.forbidden("电脑选手凭证无效，无法绑定手机手柄");
            }
            if (player.channel == null || !player.connected) {
                throw ApiException.conflict("电脑竞速端尚未连上实时房间，请稍后重试");
            }
            boolean hadController = player.controllerConnected;
            revokeController(player, "电脑端已生成新的手柄配对码");
            String code = null;
            for (int tries = 0; tries < 200; tries++) {
                String candidate = String.valueOf(CONTROLLER_CODE_BASE + random.nextInt(CONTROLLER_CODE_SPAN));
                if (!controllerLinks.containsKey(candidate)) { code = candidate; break; }
            }
            if (code == null) throw ApiException.conflict("暂时无法分配手柄配对码，请重试");
            ControllerLink link = new ControllerLink(code, room.code, player.id, now + CONTROLLER_CODE_TTL_MS);
            controllerLinks.put(code, link);
            player.controllerCode = code;
            player.controllerConnected = false;
            room.updatedAt = now;
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("code", code);
            out.put("expiresAt", link.expiresAt);
            out.put("ttlMs", CONTROLLER_CODE_TTL_MS);
            out.put("serverNow", now);
            if (hadController) {
                send(room, player, controllerStatus(false));
                if (room.phase == Phase.WAITING || room.phase == Phase.FINISHED) broadcastRoom(room, now);
            }
            log.info("房间 {} 为电脑选手 {} 签发手柄配对码 {}", room.code, player.name, code);
            return out;
        }
    }

    /**
     * 手机手柄通过 Netty 网关握手时调用：配对码只接受 {@link #issueControllerCode}
     * 签发且未绑定的有效码。绑定成功会立即通知电脑端与手机端。
     */
    public Map<String, Object> bindController(String rawCode, ClientChannel channel) {
        String code = rawCode == null ? "" : rawCode.strip();
        ControllerLink link = controllerLinks.get(code);
        if (link == null) throw ApiException.notFound("手柄配对码无效，请扫描电脑端最新的二维码");
        Room room = rooms.get(link.roomCode);
        if (room == null) {
            controllerLinks.remove(code, link);
            throw ApiException.notFound("电脑房间已关闭，请重新创建房间并绑定手柄");
        }
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = room.players.get(link.playerId);
            if (p == null || !code.equals(p.controllerCode)) {
                controllerLinks.remove(code, link);
                throw ApiException.notFound("这次手柄配对已失效，请扫描电脑端最新的二维码");
            }
            if (link.controller == null && now > link.expiresAt) {
                controllerLinks.remove(code, link);
                p.controllerCode = null;
                throw ApiException.conflict("手柄配对码已过期，请在电脑端重新生成");
            }
            ClientChannel old = link.controller;
            link.controller = channel;
            link.expiresAt = now + CONTROLLER_CODE_TTL_MS;
            controllerChannels.put(channel, link);
            if (old != null && !old.equals(channel)) {
                controllerChannels.remove(old, link);
                try { old.close(); } catch (Exception ignored) { }
            }
            p.controllerConnected = true;
            p.updatedAt = now;
            room.updatedAt = now;
            if (p.channel != null && p.connected) send(room, p, controllerStatus(true));
            if (room.phase == Phase.WAITING || room.phase == Phase.FINISHED) broadcastRoom(room, now);
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("room", room.code);
            out.put("playerId", p.id);
            out.put("playerName", p.name);
            return out;
        }
    }

    public boolean isArenaController(ClientChannel channel) {
        return channel != null && controllerChannels.containsKey(channel);
    }

    /** 手机手柄断线：保留配对码供短暂自动重连，电脑端立即回到键盘/体感待连接状态。 */
    public void detachController(ClientChannel channel) {
        ControllerLink link = controllerChannels.remove(channel);
        if (link == null) return;
        Room room = rooms.get(link.roomCode);
        if (room == null) return;
        long now = clock.getAsLong();
        synchronized (room) {
            if (!channel.equals(link.controller)) return;
            link.controller = null;
            Player p = room.players.get(link.playerId);
            if (p == null || !link.code.equals(p.controllerCode)) return;
            p.controllerConnected = false;
            p.updatedAt = now;
            room.updatedAt = now;
            if (p.channel != null && p.connected) send(room, p, controllerStatus(false));
            if (room.phase == Phase.WAITING || room.phase == Phase.FINISHED) broadcastRoom(room, now);
        }
    }

    /**
     * 将一部手机手柄的白名单模拟量只转发给它绑定的电脑选手。返回 false 表示
     * 该通道不是 Arena 手柄（由网关继续走旧单人手柄链路）。
     */
    public boolean forwardControllerInput(ClientChannel channel, JsonNode node) {
        ControllerLink link = controllerChannels.get(channel);
        if (link == null) return false;
        Room room = rooms.get(link.roomCode);
        if (room == null) return true;
        long now = clock.getAsLong();
        synchronized (room) {
            if (!channel.equals(link.controller)) return true;
            Player p = room.players.get(link.playerId);
            if (p == null || p.channel == null || !p.connected) return true;
            link.expiresAt = now + CONTROLLER_CODE_TTL_MS;
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("type", "controller_input");
            out.put("seq", Math.max(0, node.path("seq").asInt(0)));
            out.put("steer", round4(clamp(doubleField(node, "steer", 0.0), -1.0, 1.0)));
            out.put("throttle", round4(clamp(doubleField(node, "throttle", 0.0), 0.0, 1.0)));
            out.put("brake", round4(clamp(doubleField(node, "brake", 0.0), 0.0, 1.0)));
            out.put("airbrake", round4(clamp(doubleField(node, "airbrake", 0.0), -1.0, 1.0)));
            out.put("drift", round4(clamp(doubleField(node, "drift", 0.0), 0.0, 1.0)));
            send(room, p, out);
        }
        return true;
    }

    /** 手机手柄的暂停/重开事件只转发给对应电脑；联机权威发车/暂停仍由电脑端处理。 */
    public boolean forwardControllerEvent(ClientChannel channel, JsonNode node) {
        ControllerLink link = controllerChannels.get(channel);
        if (link == null) return false;
        String event = node.path("event").asText("");
        if (!Set.of("toggle-pause", "restart", "pause", "use-item").contains(event)) return true;
        Room room = rooms.get(link.roomCode);
        if (room == null) return true;
        synchronized (room) {
            if (!channel.equals(link.controller)) return true;
            Player p = room.players.get(link.playerId);
            if (p == null || p.channel == null || !p.connected) return true;
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("type", "controller_event");
            out.put("event", event);
            send(room, p, out);
        }
        return true;
    }

    /** 电脑竞速端 → 自己绑定手机的小型读数与撞击反馈（仅本人可见）。 */
    public void ingestTelemetry(String rawCode, String playerId, JsonNode node) {
        Room room = rooms.get(safeUpper(rawCode));
        if (room == null) return;
        synchronized (room) {
            Player p = room.players.get(playerId);
            if (p == null || p.controllerCode == null) return;
            ControllerLink link = controllerLinks.get(p.controllerCode);
            if (link == null || link.controller == null || controllerChannels.get(link.controller) != link) return;
            String phase = node.path("phase").asText("racing");
            if (!Set.of("countdown", "racing", "paused", "finished").contains(phase)) phase = "racing";
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("type", "race_state");
            out.put("phase", phase);
            out.put("lap", (int) clamp(longField(node, "lap", 0), 0, 20));
            out.put("maxLaps", (int) clamp(longField(node, "maxLaps", room.laps), 1, 20));
            out.put("speed", (int) Math.round(clamp(doubleField(node, "speed", 0.0), 0.0, 2000.0)));
            out.put("shield", (int) Math.round(clamp(doubleField(node, "shield", 100.0), 0.0, 100.0)));
            out.put("driftActive", node.path("driftActive").asBoolean(false));
            out.put("driftCharge", round4(clamp(doubleField(node, "driftCharge", 0.0), 0.0, 1.0)));
            out.put("impact", node.path("impact").asBoolean(false));
            out.put("impactId", (int) clamp(longField(node, "impactId", 0), 0, 1_000_000));
            out.put("intensity", round4(clamp(doubleField(node, "intensity", 0.0), 0.0, 1.0)));
            try {
                link.controller.sendText(json.writeValueAsString(out));
            } catch (Exception e) {
                log.debug("房间 {} 手柄遥测发送失败: {}", room.code, e.getMessage());
            }
        }
    }

    private Map<String, Object> controllerStatus(boolean connected) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("type", "controller_status");
        out.put("connected", connected);
        return out;
    }

    /** 撤销某台电脑当前的手柄配对并关闭旧手机手柄通道（调用方持有 room 锁）。 */
    private void revokeController(Player p, String message) {
        String code = p.controllerCode;
        p.controllerCode = null;
        p.controllerConnected = false;
        if (code == null) return;
        ControllerLink link = controllerLinks.remove(code);
        if (link == null) return;
        ClientChannel ctrl = link.controller;
        link.controller = null;
        if (ctrl == null) return;
        controllerChannels.remove(ctrl, link);
        if (message != null) {
            try { ctrl.sendText(json.writeValueAsString(Map.of("type", "error", "message", message))); } catch (Exception ignored) { }
        }
        try { ctrl.close(); } catch (Exception ignored) { }
    }

    /** 清理候场/重赛时已离线的座位，同时释放这些座位绑定的手机手柄。 */
    private void removeDisconnectedPlayers(Room room) {
        for (Player p : new ArrayList<>(room.players.values())) {
            if (p.connected) continue;
            revokeController(p, "电脑端已离开，本座位的手柄已释放");
            room.players.remove(p.id);
        }
    }

    /** 网关 pong 携带的服务器时钟采样，供竞速端估计时钟偏移。 */
    public long serverNow() {
        return clock.getAsLong();
    }

    // -------------------------------------------------------- WebSocket lifecycle

    public void attach(String rawCode, String playerId, String token, ClientChannel channel) {
        if (rawCode == null || playerId == null || token == null) {
            throw ApiException.badRequest("缺少房间、选手或连接凭证");
        }
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Player player = room.players.get(playerId);
            if (player == null || !constantTimeEquals(player.token, token)) {
                throw ApiException.forbidden("选手凭证无效");
            }
            ClientChannel old = player.channel;
            player.channel = channel;
            player.connected = true;
            player.disconnectedAt = 0;
            player.updatedAt = now;
            if (room.phase == Phase.WAITING || room.phase == Phase.FINISHED) {
                player.ready = false;
                player.prepared = false;
            }
            room.updatedAt = now;
            if (old != null && !old.equals(channel)) {
                try { old.close(); } catch (Exception ignored) { }
            }
            // Direct hello carries the private player id mapping, current room
            // and the server clock sample used for countdown compensation.
            Map<String, Object> hello = new LinkedHashMap<>();
            hello.put("type", "arena_hello");
            hello.put("serverNow", now);
            hello.put("selfPlayerId", player.id);
            hello.put("room", publicRoomView(room, now));
            send(room, player, hello);
            if (room.phase == Phase.COUNTDOWN || room.phase == Phase.RACING) {
                broadcastSnapshot(room, now, true);
            } else {
                broadcastRoom(room, now);
            }
        }
    }

    public void detach(String rawCode, String playerId, ClientChannel channel) {
        if (rawCode == null || playerId == null) return;
        Room room = rooms.get(safeUpper(rawCode));
        if (room == null) return;
        long now = clock.getAsLong();
        synchronized (room) {
            Player player = room.players.get(playerId);
            if (player == null || player.channel == null || !player.channel.equals(channel)) return;
            player.channel = null;
            player.connected = false;
            player.disconnectedAt = now;
            player.ready = false;
            player.prepared = false;
            player.updatedAt = now;
            room.updatedAt = now;
            if (room.phase == Phase.WAITING) {
                ensureHost(room);
                broadcastRoom(room, now);
            } else if (room.phase == Phase.COUNTDOWN || room.phase == Phase.RACING) {
                broadcastSnapshot(room, now, true);
                finalizeIfDone(room, now);
            } else {
                ensureHost(room);
                broadcastRoom(room, now);
            }
        }
    }

    // ----------------------------------------------------------- Lobby / control

    /** 候场阶段切换飞船外观；不影响已开始的对局与任何物理参数。 */
    public void setShip(String rawCode, String playerId, String rawShipId) {
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = requirePlayer(room, playerId);
            if (room.phase != Phase.WAITING) return;
            p.shipId = normalizeShipId(rawShipId);
            p.ready = false; // 换船后需要重新确认准备
            p.updatedAt = now;
            room.updatedAt = now;
            broadcastRoom(room, now);
        }
    }

    public void setReady(String rawCode, String playerId, boolean ready) {
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = requirePlayer(room, playerId);
            if (room.phase != Phase.WAITING) return;
            p.ready = ready && p.connected && p.prepared;
            p.updatedAt = now;
            room.updatedAt = now;
            broadcastRoom(room, now);
        }
    }

    /** 手机完成赛道资源预热后上报；房主必须在所有在线选手就绪且资源就绪后才能发车。 */
    public void setPrepared(String rawCode, String playerId, boolean prepared) {
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = requirePlayer(room, playerId);
            if (room.phase != Phase.WAITING) return;
            p.prepared = prepared && p.connected;
            if (!p.prepared) p.ready = false;
            p.updatedAt = now;
            room.updatedAt = now;
            broadcastRoom(room, now);
        }
    }

    public void startRace(String rawCode, String playerId) {
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Player host = requirePlayer(room, playerId);
            if (room.phase != Phase.WAITING) throw ApiException.conflict("当前不在候场阶段");
            if (!host.id.equals(room.hostId)) throw ApiException.forbidden("只有房主可以发车");
            List<Player> present = room.players.values().stream().filter(p -> p.connected).toList();
            if (present.size() < 2) throw ApiException.conflict("至少需要 2 名手机选手到场才能发车");
            for (Player p : present) {
                if (!p.ready) throw ApiException.conflict("还有选手未准备：" + p.name);
                if (!p.prepared) throw ApiException.conflict("还有手机正在预热赛道：" + p.name);
            }
            // Remove seats that disconnected while waiting so no ghost racer
            // enters the shared race.
            removeDisconnectedPlayers(room);
            room.raceId = randomId(10);
            room.phase = Phase.COUNTDOWN;
            room.startAt = now + countdownMs;
            room.lastSnapshotAt = 0;
            room.finishedAt = 0;
            room.results = List.of();
            room.traps.clear();
            for (Player p : room.players.values()) {
                p.resetRaceState();
            }
            room.updatedAt = now;
            Map<String, Object> msg = new LinkedHashMap<>();
            msg.put("type", "race_started");
            msg.put("serverNow", now);
            msg.put("raceId", room.raceId);
            msg.put("startAt", room.startAt);
            msg.put("laps", room.laps);
            msg.put("difficulty", room.difficulty);
            msg.put("trackId", room.trackId);
            msg.put("room", publicRoomView(room, now));
            broadcast(room, msg);
            log.info("房间 {} 发车倒计时：{} ms，{} 名选手，{} 圈，赛道 {}", room.code, countdownMs, room.players.size(), room.laps, room.trackId);
        }
    }

    public void rematch(String rawCode, String playerId) {
        Room room = requireRoom(normalizeCode(rawCode));
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = requirePlayer(room, playerId);
            if (room.phase != Phase.FINISHED) throw ApiException.conflict("本局尚未结算");
            if (!p.id.equals(room.hostId)) throw ApiException.forbidden("只有房主可以发起下一局");
            removeDisconnectedPlayers(room);
            ensureHost(room);
            room.phase = Phase.WAITING;
            room.raceId = null;
            room.startAt = 0;
            room.finishedAt = 0;
            room.lastSnapshotAt = 0;
            room.results = List.of();
            room.traps.clear();
            for (Player pl : room.players.values()) pl.resetLobbyState();
            room.updatedAt = now;
            broadcastRoom(room, now);
        }
    }

    public void leave(String rawCode, String playerId) {
        Room room = rooms.get(safeUpper(rawCode));
        if (room == null) return;
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = room.players.get(playerId);
            if (p == null) return;
            revokeController(p, "电脑端已离开房间");
            ClientChannel old = p.channel;
            p.channel = null;
            p.connected = false;
            p.ready = false;
            p.prepared = false;
            room.updatedAt = now;
            if (room.phase == Phase.WAITING || room.phase == Phase.FINISHED) {
                room.players.remove(playerId);
                if (old != null) {
                    try { old.close(); } catch (Exception ignored) { }
                }
                if (room.players.values().stream().noneMatch(pl -> pl.connected)) {
                    rooms.remove(room.code, room);
                } else if (room.phase == Phase.WAITING) {
                    ensureHost(room);
                    broadcastRoom(room, now);
                } else {
                    ensureHost(room);
                    broadcastRoom(room, now);
                }
            } else {
                if (p.status.equals("racing")) {
                    p.status = "dnf";
                    p.finishReason = "LEFT";
                    p.finishAt = now;
                }
                ensureHost(room);
                broadcastSnapshot(room, now, true);
                finalizeIfDone(room, now);
            }
        }
    }

    // ----------------------------------------------------------- Race telemetry

    /** 处理一帧手机发来的本地飞船遥测；未知字段一律丢弃。 */
    public void ingestState(String rawCode, String playerId, JsonNode node) {
        Room room = rooms.get(safeUpper(rawCode));
        if (room == null) return;
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = room.players.get(playerId);
            if (p == null || room.phase == Phase.WAITING || room.phase == Phase.FINISHED) return;
            boolean poseOnly = false;
            if (room.phase == Phase.COUNTDOWN) {
                if (now < room.startAt) poseOnly = true;
                else goLive(room, now);
            }
            if (!"racing".equals(p.status)) return;
            long seq = longField(node, "seq", -1L);
            if (seq <= p.seq) return;
            p.seq = seq;
            double prevX = p.x, prevZ = p.z;
            p.x = clamp(doubleField(node, "x", p.x), -5000, 5000);
            p.y = clamp(doubleField(node, "y", p.y), 0, 3000);
            p.z = clamp(doubleField(node, "z", p.z), -5000, 5000);
            p.yaw = clamp(doubleField(node, "yaw", p.yaw), -100, 100);
            p.roll = clamp(doubleField(node, "roll", p.roll), -2, 2);
            if (poseOnly) {
                // Before GO only the grid pose is accepted (so every computer can
                // draw all rival ships during the countdown); progress/timing
                // fields cannot be advanced before the shared start signal.
                p.speedKph = 0;
                p.shield = 100;
                p.drifting = false;
                p.lap = 1;
                p.checkpoint = 0;
                p.progress = 0;
                p.updatedAt = now;
                room.updatedAt = now;
                if (now - room.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) broadcastSnapshot(room, now, false);
                return;
            }
            p.speedKph = (int) Math.round(clamp(doubleField(node, "speedKph", 0), 0, 1000));
            p.shield = (int) Math.round(clamp(doubleField(node, "shield", 100), 0, 100));
            p.drifting = node.path("drifting").asBoolean(false);
            p.lap = Math.max(1, Math.min(room.laps, intField(node, "lap", 1)));
            p.checkpoint = Math.max(0, Math.min(CHECKPOINT_COUNT, intField(node, "checkpoint", 0)));
            p.progress = clamp(doubleField(node, "progress", p.progress), 0, room.laps + 0.999);
            p.updatedAt = now;
            room.updatedAt = now;
            checkTraps(room, p, prevX, prevZ, now);
            if (now - room.lastSnapshotAt >= SNAPSHOT_INTERVAL_MS) {
                broadcastSnapshot(room, now, false);
            }
        }
    }

    /** v10 联机道具：导弹/地雷由服务端裁决；氮气/护盾完全在本地客户端即时生效。 */
    public void useItem(String rawCode, String playerId, JsonNode node) {
        Room room = rooms.get(safeUpper(rawCode));
        if (room == null) return;
        long now = clock.getAsLong();
        synchronized (room) {
            Player actor = room.players.get(playerId);
            if (actor == null || room.phase != Phase.RACING || !"racing".equals(actor.status)) return;
            String item = node == null ? "" : node.path("item").asText("").trim().toLowerCase(Locale.ROOT);
            if (!ARENA_ITEM_IDS.contains(item)) return;
            if (now < actor.nextItemAt) return;
            actor.nextItemAt = now + ITEM_COOLDOWN_MS;
            room.updatedAt = now;
            if ("missile".equals(item)) {
                Player target = nearestAhead(room, actor);
                Map<String, Object> event = new LinkedHashMap<>();
                event.put("type", "item_event");
                event.put("item", "missile");
                event.put("actorId", actor.id);
                event.put("actorName", actor.name);
                if (target == null) {
                    event.put("kind", "missile-miss");
                } else {
                    event.put("kind", "missile-hit");
                    event.put("targetId", target.id);
                    event.put("targetName", target.name);
                    log.info("房间 {}：{} 的追踪导弹命中 {}", room.code, actor.name, target.name);
                }
                broadcast(room, event);
                return;
            }
            // mine：服务端写入赛场陷阱并广播给所有客户端渲染/判定。
            if (room.traps.size() >= MAX_TRAPS) room.traps.remove(0);
            double x = clamp(doubleField(node, "x", actor.x), -5000, 5000);
            double y = clamp(doubleField(node, "y", actor.y), 0, 3000);
            double z = clamp(doubleField(node, "z", actor.z), -5000, 5000);
            Trap trap = new Trap(randomId(8), actor.id, actor.name, x, y, z, now);
            room.traps.add(trap);
            Map<String, Object> event = new LinkedHashMap<>();
            event.put("type", "item_event");
            event.put("item", "mine");
            event.put("kind", "trap-placed");
            event.put("trapId", trap.id);
            event.put("actorId", actor.id);
            event.put("actorName", actor.name);
            event.put("x", round2(x));
            event.put("y", round2(y));
            event.put("z", round2(z));
            broadcast(room, event);
        }
    }

    /** 找出连续路线进度上位于施放者前方最近的仍在比赛选手；领跑者无目标时导弹落空。 */
    private Player nearestAhead(Room room, Player actor) {
        Player best = null;
        double bestGap = Double.MAX_VALUE;
        for (Player other : room.players.values()) {
            if (other == actor || !other.connected || !"racing".equals(other.status)) continue;
            double gap = other.progress - actor.progress;
            if (gap > 0.00001 && gap < bestGap) {
                bestGap = gap;
                best = other;
            }
        }
        if (best != null) return best;
        // 极少数旧客户端未上报连续 progress 时回退到圈/检查点排序的上一名。
        List<Player> sorted = sortedPlayers(room);
        int idx = sorted.indexOf(actor);
        for (int i = idx - 1; i >= 0; i--) {
            if ("racing".equals(sorted.get(i).status)) return sorted.get(i);
        }
        return null;
    }

    private void checkTraps(Room room, Player runner, double prevX, double prevZ, long now) {
        if (room.traps.isEmpty()) return;
        room.traps.removeIf(t -> now - t.createdAt > TRAP_TTL_MS);
        java.util.Iterator<Trap> it = room.traps.iterator();
        while (it.hasNext()) {
            Trap trap = it.next();
            if (trap.ownerId.equals(runner.id)) continue;
            if (distancePointToSegment(trap.x, trap.z, prevX, prevZ, runner.x, runner.z) > TRAP_HIT_RADIUS) continue;
            it.remove();
            Map<String, Object> event = new LinkedHashMap<>();
            event.put("type", "item_event");
            event.put("item", "mine");
            event.put("kind", "mine-hit");
            event.put("trapId", trap.id);
            event.put("actorId", trap.ownerId);
            event.put("actorName", trap.ownerName);
            event.put("targetId", runner.id);
            event.put("targetName", runner.name);
            broadcast(room, event);
            log.info("房间 {}：{} 触发了 {} 的电磁地雷", room.code, runner.name, trap.ownerName);
        }
    }

    private static double distancePointToSegment(double px, double pz, double ax, double az, double bx, double bz) {
        double dx = bx - ax, dz = bz - az;
        double len2 = dx * dx + dz * dz;
        double t = len2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        double qx = ax + dx * t, qz = az + dz * t;
        return Math.hypot(px - qx, pz - qz);
    }

    /** 手机报告冲线；服务端用自己计算的 elapsed 为上报总时长封顶，再决定名次。 */
    public void finish(String rawCode, String playerId, JsonNode node) {
        Room room = rooms.get(safeUpper(rawCode));
        if (room == null) return;
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = room.players.get(playerId);
            if (p == null) return;
            if (room.phase == Phase.COUNTDOWN && now >= room.startAt) goLive(room, now);
            if (room.phase != Phase.RACING) throw ApiException.conflict("当前不在比赛中");
            if (!"racing".equals(p.status)) return;
            long elapsed = Math.max(0, now - room.startAt);
            long reported = longField(node, "totalMs", -1L);
            long minTotal = Math.max(2000L, 2000L * room.laps);
            if (reported < minTotal || reported > elapsed + 5000L) {
                throw ApiException.badRequest("完赛时间与比赛时钟不一致");
            }
            long official = Math.min(reported, elapsed);
            if (official < minTotal) official = minTotal;
            p.totalMs = official;
            p.status = "finished";
            p.finishAt = now;
            p.lap = room.laps;
            p.checkpoint = CHECKPOINT_COUNT;
            p.speedKph = (int) Math.round(clamp(longField(node, "topSpeedKph", 0), 0, 1000));
            p.topSpeedKph = (long) p.speedKph;
            p.collisions = clamp(longField(node, "collisions", 0), 0, 100000);
            long bestLap = longField(node, "bestLapMs", 0);
            p.bestLapMs = bestLap > 0 && bestLap <= official ? bestLap : official / room.laps;
            List<Long> laps = new ArrayList<>();
            JsonNode lapNode = node.path("lapTimesMs");
            if (lapNode.isArray()) {
                for (JsonNode v : lapNode) {
                    if (laps.size() >= 3) break;
                    if (v.isNumber()) laps.add(clamp(v.asLong(0), 0, official));
                }
            }
            p.lapTimesMs = List.copyOf(laps);
            p.updatedAt = now;
            room.updatedAt = now;
            log.info("房间 {}：{} 完赛 {} ms", room.code, p.name, official);
            broadcastSnapshot(room, now, true);
            finalizeIfDone(room, now);
        }
    }

    public void retire(String rawCode, String playerId, String reason) {
        Room room = rooms.get(safeUpper(rawCode));
        if (room == null) return;
        long now = clock.getAsLong();
        synchronized (room) {
            Player p = room.players.get(playerId);
            if (p == null || !"racing".equals(p.status)) return;
            if (room.phase != Phase.RACING && room.phase != Phase.COUNTDOWN) return;
            p.status = "dnf";
            p.finishAt = now;
            p.finishReason = reason == null ? "DNF" : reason.substring(0, Math.min(24, reason.length()));
            p.updatedAt = now;
            room.updatedAt = now;
            broadcastSnapshot(room, now, true);
            finalizeIfDone(room, now);
        }
    }

    // --------------------------------------------------------------- Scheduler

    @Scheduled(fixedDelay = 50)
    public void scheduledTick() {
        try {
            tick(clock.getAsLong());
        } catch (Exception e) {
            log.warn("联机房间定时推进异常: {}", e.getMessage());
        }
    }

    /** 可确定性测试的时钟推进：负责倒计时→比赛、断线判负、超时与空房清理。 */
    public void tick(long now) {
        for (Room room : rooms.values()) {
            synchronized (room) {
                if (room.phase == Phase.COUNTDOWN && now >= room.startAt) goLive(room, now);
                if (room.phase == Phase.COUNTDOWN && now < room.startAt
                        && now - room.lastSnapshotAt >= 66) {
                    // Grid poses arrive from every computer before GO. Broadcasting
                    // them here makes all N ships visible while waiting on the lights.
                    broadcastSnapshot(room, now, false);
                }
                if (room.phase == Phase.RACING) {
                    boolean changed = false;
                    for (Player p : room.players.values()) {
                        if ("racing".equals(p.status) && !p.connected && p.disconnectedAt > 0
                                && now - p.disconnectedAt >= disconnectGraceMs) {
                            p.status = "dnf";
                            p.finishReason = "DISCONNECTED";
                            p.finishAt = now;
                            changed = true;
                        }
                    }
                    if (changed) broadcastSnapshot(room, now, true);
                    // 15 Hz heartbeat snapshots keep rival ships/global map
                    // moving even if one phone has a brief input/update gap.
                    else if (now - room.lastSnapshotAt >= 66) broadcastSnapshot(room, now, false);
                    if (now - room.startAt >= maxRaceMs) {
                        for (Player p : room.players.values()) {
                            if ("racing".equals(p.status)) {
                                p.status = "dnf";
                                p.finishReason = "TIMEOUT";
                                p.finishAt = now;
                            }
                        }
                        broadcastSnapshot(room, now, true);
                    }
                    finalizeIfDone(room, now);
                }
                // Idle / abandoned room cleanup.
                long connected = room.players.values().stream().filter(p -> p.connected).count();
                if (connected == 0 && now - room.updatedAt > EMPTY_ROOM_GRACE_MS) {
                    rooms.remove(room.code, room);
                } else if (room.phase == Phase.WAITING && now - room.updatedAt > IDLE_ROOM_MS) {
                    for (Player p : room.players.values()) {
                        revokeController(p, "房间因长时间无人操作已关闭");
                        if (p.channel != null) {
                            try { p.channel.close(); } catch (Exception ignored) { }
                        }
                    }
                    rooms.remove(room.code, room);
                } else if (now - room.createdAt > 4 * 60 * 60 * 1000L) {
                    for (Player p : room.players.values()) revokeController(p, "房间已关闭");
                    rooms.remove(room.code, room);
                } else {
                    for (Player p : room.players.values()) {
                        if (p.controllerCode == null) continue;
                        ControllerLink link = controllerLinks.get(p.controllerCode);
                        if (link != null && link.controller == null && now > link.expiresAt) {
                            controllerLinks.remove(link.code, link);
                            p.controllerCode = null;
                        }
                    }
                }
            }
        }
    }

    private void goLive(Room room, long now) {
        if (room.phase != Phase.COUNTDOWN) return;
        room.phase = Phase.RACING;
        room.lastSnapshotAt = now;
        room.updatedAt = now;
        Map<String, Object> msg = new LinkedHashMap<>();
        msg.put("type", "race_live");
        msg.put("serverNow", now);
        msg.put("raceId", room.raceId);
        msg.put("startAt", room.startAt);
        broadcast(room, msg);
        broadcastSnapshot(room, now, true);
        log.info("房间 {} 比赛进行中", room.code);
    }

    private void finalizeIfDone(Room room, long now) {
        if (room.phase != Phase.RACING && room.phase != Phase.COUNTDOWN) return;
        if (now < room.startAt) return;
        boolean allDone = room.players.values().stream().allMatch(p -> !"racing".equals(p.status));
        if (!allDone || room.players.isEmpty()) return;
        room.phase = Phase.FINISHED;
        room.finishedAt = now;
        ensureHost(room);
        room.updatedAt = now;
        List<Player> sorted = sortedPlayers(room);
        List<Map<String, Object>> results = new ArrayList<>();
        int rank = 1;
        for (Player p : sorted) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("rank", rank++);
            row.put("id", p.id);
            row.put("name", p.name);
            row.put("color", p.color);
            row.put("shipId", p.shipId);
            row.put("status", p.status);
            row.put("totalMs", p.totalMs);
            row.put("bestLapMs", p.bestLapMs);
            row.put("topSpeedKph", p.topSpeedKph);
            row.put("collisions", p.collisions);
            row.put("lapTimesMs", p.lapTimesMs);
            row.put("lapsCompleted", "finished".equals(p.status) ? room.laps : Math.max(0, p.lap - 1));
            row.put("reason", p.finishReason);
            results.add(row);
        }
        room.results = List.copyOf(results);
        Map<String, Object> msg = new LinkedHashMap<>();
        msg.put("type", "race_finished");
        msg.put("serverNow", now);
        msg.put("raceId", room.raceId);
        msg.put("results", results);
        msg.put("room", publicRoomView(room, now));
        broadcast(room, msg);
        log.info("房间 {} 完赛，冠军 {}", room.code, results.isEmpty() ? "-" : results.get(0).get("name"));
    }

    // --------------------------------------------------------------- Views

    private Map<String, Object> sessionPayload(Room room, Player player, long now) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("serverNow", now);
        out.put("room", publicRoomView(room, now));
        Map<String, Object> self = new LinkedHashMap<>();
        self.put("id", player.id);
        self.put("name", player.name);
        self.put("color", player.color);
        self.put("shipId", player.shipId);
        self.put("token", player.token);
        self.put("isHost", player.id.equals(room.hostId));
        self.put("slot", player.slot);
        out.put("player", self);
        return out;
    }

    private Map<String, Object> publicRoomView(Room room, long now) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("code", room.code);
        out.put("phase", room.phase.name().toLowerCase(Locale.ROOT));
        out.put("laps", room.laps);
        out.put("difficulty", room.difficulty);
        out.put("trackId", room.trackId);
        out.put("hostId", room.hostId);
        out.put("maxPlayers", MAX_PLAYERS);
        out.put("checkpointCount", CHECKPOINT_COUNT);
        out.put("countdownMs", countdownMs);
        out.put("createdAt", room.createdAt);
        out.put("startAt", room.startAt);
        out.put("raceId", room.raceId);
        out.put("finishedAt", room.finishedAt);
        out.put("results", room.results);
        out.put("canStart", canStart(room));
        List<Map<String, Object>> players = new ArrayList<>();
        List<Player> sorted = sortedPlayers(room);
        Map<String, Integer> ranks = new LinkedHashMap<>();
        for (int i = 0; i < sorted.size(); i++) ranks.put(sorted.get(i).id, i + 1);
        for (Player p : room.players.values()) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", p.id);
            row.put("name", p.name);
            row.put("color", p.color);
            row.put("shipId", p.shipId);
            row.put("isHost", p.id.equals(room.hostId));
            row.put("slot", p.slot);
            row.put("connected", p.connected);
            row.put("controllerConnected", p.controllerConnected);
            row.put("ready", p.ready);
            row.put("prepared", p.prepared);
            row.put("status", p.status);
            row.put("rank", ranks.getOrDefault(p.id, 0));
            row.put("lap", p.lap);
            row.put("checkpoint", p.checkpoint);
            row.put("progress", progressOf(room, p));
            row.put("speedKph", p.speedKph);
            row.put("shield", p.shield);
            row.put("drifting", p.drifting);
            if (p.lap > 1 || p.status.equals("finished") || p.status.equals("dnf") || p.x != 0 || p.z != 0) {
                row.put("x", round2(p.x));
                row.put("y", round2(p.y));
                row.put("z", round2(p.z));
                row.put("yaw", round3(p.yaw));
                row.put("roll", round3(p.roll));
            }
            row.put("totalMs", p.totalMs);
            row.put("bestLapMs", p.bestLapMs);
            row.put("finishReason", p.finishReason);
            players.add(row);
        }
        out.put("players", players);
        out.put("online", room.players.values().stream().filter(p -> p.connected).count());
        return out;
    }

    private boolean canStart(Room room) {
        if (room.phase != Phase.WAITING) return false;
        List<Player> present = room.players.values().stream().filter(p -> p.connected).toList();
        return present.size() >= 2 && present.stream().allMatch(p -> p.ready && p.prepared)
                && present.size() == room.players.size();
    }

    private void broadcastRoom(Room room, long now) {
        Map<String, Object> msg = new LinkedHashMap<>();
        msg.put("type", "room_state");
        msg.put("serverNow", now);
        msg.put("room", publicRoomView(room, now));
        broadcast(room, msg);
    }

    private void broadcastSnapshot(Room room, long now, boolean force) {
        if (!force && now - room.lastSnapshotAt < SNAPSHOT_INTERVAL_MS) return;
        room.lastSnapshotAt = now;
        Map<String, Object> msg = new LinkedHashMap<>();
        msg.put("type", "snapshot");
        msg.put("serverNow", now);
        msg.put("raceId", room.raceId);
        msg.put("phase", room.phase.name().toLowerCase(Locale.ROOT));
        msg.put("startAt", room.startAt);
        Map<String, Object> view = publicRoomView(room, now);
        msg.put("players", view.get("players"));
        msg.put("results", view.get("results"));
        broadcast(room, msg);
    }

    private void broadcast(Room room, Map<String, Object> message) {
        String text;
        try {
            text = json.writeValueAsString(message);
        } catch (Exception e) {
            log.warn("联机消息序列化失败: {}", e.getMessage());
            return;
        }
        for (Player p : room.players.values()) sendText(room, p, text);
    }

    private void send(Room room, Player p, Map<String, Object> message) {
        try {
            sendText(room, p, json.writeValueAsString(message));
        } catch (Exception e) {
            log.warn("联机消息序列化失败: {}", e.getMessage());
        }
    }

    private void sendText(Room room, Player p, String text) {
        ClientChannel ch = p.channel;
        if (ch == null) return;
        try {
            ch.sendText(text);
        } catch (Exception e) {
            log.debug("房间 {} 向 {} 发送失败: {}", room.code, p.name, e.getMessage());
        }
    }

    public void sendError(ClientChannel channel, String message) {
        if (channel == null) return;
        try {
            channel.sendText(json.writeValueAsString(Map.of("type", "error", "message", message == null ? "请求失败" : message)));
        } catch (Exception ignored) { }
    }

    // --------------------------------------------------------------- Ordering

    private static int statusBucket(Player p) {
        if ("finished".equals(p.status)) return 0;
        if ("dnf".equals(p.status)) return 2;
        if ("racing".equals(p.status)) return 1;
        return 1;
    }

    private static int progressOf(Room room, Player p) {
        if ("finished".equals(p.status)) return (room.laps + 1) * (CHECKPOINT_COUNT + 1);
        if ("dnf".equals(p.status)) return (p.lap - 1) * (CHECKPOINT_COUNT + 1) + p.checkpoint;
        return (p.lap - 1) * (CHECKPOINT_COUNT + 1) + p.checkpoint;
    }

    private List<Player> sortedPlayers(Room room) {
        List<Player> sorted = new ArrayList<>(room.players.values());
        sorted.sort(Comparator
                .comparingInt(ArenaService::statusBucket)
                .thenComparingLong(p -> "finished".equals(p.status) && p.totalMs != null ? p.totalMs : Long.MAX_VALUE)
                .thenComparingInt(p -> -progressOf(room, p))
                .thenComparingLong(p -> p.finishAt == 0 ? Long.MAX_VALUE : p.finishAt)
                .thenComparing(p -> p.id));
        return sorted;
    }

    private void ensureHost(Room room) {
        Player current = room.players.get(room.hostId);
        if (current != null && current.connected) return;
        Player next = room.players.values().stream().filter(p -> p.connected).findFirst().orElse(null);
        if (next != null) room.hostId = next.id;
    }

    // --------------------------------------------------------------- Helpers

    private Room requireRoom(String code) {
        Room room = rooms.get(code);
        if (room == null) throw ApiException.notFound("房间不存在或已关闭");
        return room;
    }

    private static Player requirePlayer(Room room, String playerId) {
        Player p = playerId == null ? null : room.players.get(playerId);
        if (p == null) throw ApiException.forbidden("选手不属于该房间");
        if (p.channel == null && !p.connected) throw ApiException.conflict("连接尚未就绪，请稍后重试");
        return p;
    }

    private Player newPlayer(String name, String color) {
        return newPlayer(name, color, "feisar");
    }

    private Player newPlayer(String name, String color, String shipId) {
        Player p = new Player(randomId(10), name, color, randomHex(24));
        p.shipId = normalizeShipId(shipId);
        return p;
    }

    private String pickColor(Room room) {
        int[] used = new int[COLORS.length];
        for (Player p : room.players.values()) {
            for (int i = 0; i < COLORS.length; i++) if (COLORS[i].equals(p.color)) used[i]++;
        }
        int best = 0;
        for (int i = 1; i < used.length; i++) if (used[i] < used[best]) best = i;
        return COLORS[best];
    }

    /** Stable starting-grid slot (0..7), reused after a seat leaves. Drives staggered phone spawns. */
    private static int firstFreeSlot(Room room) {
        boolean[] used = new boolean[MAX_PLAYERS];
        for (Player p : room.players.values()) if (p.slot >= 0 && p.slot < MAX_PLAYERS) used[p.slot] = true;
        for (int i = 0; i < used.length; i++) if (!used[i]) return i;
        return room.players.size();
    }

    private String randomCode() {
        StringBuilder b = new StringBuilder(CODE_LENGTH);
        for (int i = 0; i < CODE_LENGTH; i++) b.append(CODE_ALPHABET.charAt(random.nextInt(CODE_ALPHABET.length())));
        return b.toString();
    }

    private String randomId(int length) {
        return randomHex(length / 2 + 1).substring(0, length);
    }

    private String randomHex(int bytes) {
        byte[] data = new byte[bytes];
        random.nextBytes(data);
        StringBuilder b = new StringBuilder(bytes * 2);
        for (byte v : data) b.append(String.format("%02x", v & 0xff));
        return b.toString();
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) return false;
        return java.security.MessageDigest.isEqual(a.getBytes(java.nio.charset.StandardCharsets.UTF_8),
                b.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    }

    private static String normalizeCode(String raw) {
        if (raw == null) throw ApiException.badRequest("请输入房间码");
        String code = raw.strip().toUpperCase(Locale.ROOT);
        if (!code.matches("[A-HJ-NP-Z2-9]{6}")) throw ApiException.badRequest("房间码应为 6 位（不含易混字符 0/O/1/I）");
        return code;
    }

    private static String safeUpper(String raw) {
        return raw == null ? "" : raw.strip().toUpperCase(Locale.ROOT);
    }

    static String normalizeName(String raw) {
        if (raw == null) throw ApiException.badRequest("请输入选手昵称");
        String cleaned = raw.strip().replaceAll("[\\p{Cntrl}]", "").replaceAll("\\s+", " ");
        int count = cleaned.codePointCount(0, cleaned.length());
        if (count < 1) throw ApiException.badRequest("请输入 1–12 个字符的昵称");
        if (count > 12) throw ApiException.badRequest("昵称最多 12 个字符");
        return cleaned;
    }

    private static double doubleField(JsonNode node, String field, double fallback) {
        JsonNode v = node.path(field);
        if (!v.isNumber()) return fallback;
        double d = v.asDouble();
        return Double.isFinite(d) ? d : fallback;
    }

    private static long longField(JsonNode node, String field, long fallback) {
        JsonNode v = node.path(field);
        return v.isNumber() ? v.asLong(fallback) : fallback;
    }

    private static int intField(JsonNode node, String field, int fallback) {
        JsonNode v = node.path(field);
        return v.isNumber() ? v.asInt(fallback) : fallback;
    }

    private static double clamp(double value, double lo, double hi) {
        if (!Double.isFinite(value)) return lo;
        return Math.max(lo, Math.min(hi, value));
    }

    private static long clamp(long value, long lo, long hi) {
        return Math.max(lo, Math.min(hi, value));
    }

    private static double round2(double v) { return Math.round(v * 100.0) / 100.0; }
    private static double round3(double v) { return Math.round(v * 1000.0) / 1000.0; }
    private static double round4(double v) { return Math.round(v * 10_000.0) / 10_000.0; }
}
