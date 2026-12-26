package com.snowrush.gateway;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.snowrush.arena.ArenaService;
import com.snowrush.auth.AuthService;
import com.snowrush.auth.JwtService;
import com.snowrush.common.ApiException;
import com.snowrush.game.GameService;
import com.snowrush.game.PairService;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.SimpleChannelInboundHandler;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketServerProtocolHandler;
import io.netty.util.AttributeKey;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * WebSocket 业务 Handler：连接鉴权、配对绑定、输入/事件转发、心跳、超时清理、分数入库。
 *
 * 线程模型：Netty 每个连接一个 EventLoop 线程；配对状态由 PairService 的
 * synchronized 方法保护；每个通道的活动时间戳用 ConcurrentHashMap 跟踪，
 * 由 GatewayServer 的定时任务统一扫描关闭。
 */
public class GatewayHandler extends SimpleChannelInboundHandler<WebSocketFrame> {

    private static final Logger log = LoggerFactory.getLogger(GatewayHandler.class);
    private static final AttributeKey<String> ROLE = AttributeKey.valueOf("snowrush.role");
    private static final AttributeKey<String> ARENA_ROOM = AttributeKey.valueOf("snowrush.arena.room");
    private static final AttributeKey<String> ARENA_PLAYER = AttributeKey.valueOf("snowrush.arena.player");
    private static final Set<String> CONTROLLER_EVENTS = Set.of("restart", "toggle-pause", "pause", "use-item");
    private static final Set<String> RACE_PHASES = Set.of("countdown", "racing", "paused", "finished");

    private final ObjectMapper json;
    private final PairService pairService;
    private final JwtService jwtService;
    private final AuthService authService;
    private final GameService gameService;
    private final ArenaService arenaService;
    private final HeartbeatTracker heartbeatTracker;

    public GatewayHandler(ObjectMapper json, PairService pairService, JwtService jwtService,
                          AuthService authService, GameService gameService,
                          ArenaService arenaService,
                          HeartbeatTracker heartbeatTracker) {
        this.json = json;
        this.pairService = pairService;
        this.jwtService = jwtService;
        this.authService = authService;
        this.gameService = gameService;
        this.arenaService = arenaService;
        this.heartbeatTracker = heartbeatTracker;
    }

    @Override
    public void userEventTriggered(ChannelHandlerContext ctx, Object evt) {
        // WebSocket 握手完成后才进行配对绑定（channelActive 时握手尚未完成，发帧会失败）
        if (evt instanceof WebSocketServerProtocolHandler.HandshakeComplete) {
            bindAndPair(ctx.channel());
        } else {
            ctx.fireUserEventTriggered(evt);
        }
    }

    private void bindAndPair(Channel ch) {
        Map<String, java.util.List<String>> params =
                ch.attr(GatewayInitializer.QUERY_PARAMS).get();
        Map<String, String> q = flatten(params);
        String role = q.get("role");
        ch.attr(ROLE).set(role);

        // v7: 电脑竞速端使用独立的房间/选手凭证进入 Arena 房间。
        if ("arena".equals(role)) {
            String room = q.get("room");
            String player = q.get("player");
            String token = q.get("token");
            try {
                arenaService.attach(room, player, token, new ChannelImpl(ch));
                ch.attr(ARENA_ROOM).set(room == null ? "" : room.strip().toUpperCase(java.util.Locale.ROOT));
                ch.attr(ARENA_PLAYER).set(player);
                log.info("联机选手 {} 已连接房间 {}", player, room);
            } catch (ApiException e) {
                sendErrorAndClose(ch, e.getMessage());
            }
            return;
        }

        String code = q.get("code");
        // v7.1: 每台电脑可在房间内为自己的飞船签发一个 Arena 手柄码。手机仍使用
        // 同一个零构建陀螺仪手柄页和 role=controller，但输入只转发到绑定的那台电脑。
        // Arena 码段（1000–4999）与旧 PC 单人模式码段（5000–9999）互不重叠。
        if ("controller".equals(role) && code != null && pairService.lookup(code) == null) {
            try {
                ArenaService.ClientChannel handle = new ChannelImpl(ch);
                Map<String, Object> binding = arenaService.bindController(code, handle);
                sendText(ch, toJson(Map.of("type", "paired", "ok", true, "code", code.strip())));
                log.info("体感手柄 {} 已绑定房间 {} 的电脑选手 {}", code.strip(), binding.get("room"), binding.get("playerName"));
            } catch (ApiException e) {
                sendErrorAndClose(ch, e.getMessage());
            }
            return;
        }
        PairService.PairState state = (code == null) ? null : pairService.lookup(code);
        if (state == null) {
            sendErrorAndClose(ch, "配对码无效或已过期");
            return;
        }

        if ("player".equals(role)) {
            String token = q.get("token");
            if (token == null) {
                sendErrorAndClose(ch, "缺少 token");
                return;
            }
            long userId;
            try {
                userId = Long.parseLong(jwtService.parse(token).getSubject());
            } catch (Exception e) {
                sendErrorAndClose(ch, "token 无效或已过期");
                return;
            }
            if (userId != state.userId()) {
                sendErrorAndClose(ch, "配对码与用户不匹配");
                return;
            }
            state.bindPlayer(new ChannelImpl(ch));
            log.info("玩家通道已绑定配对码 {}", code);
        } else if ("controller".equals(role)) {
            state.bindController(new ChannelImpl(ch));
            log.info("手柄通道已绑定配对码 {}", code);
        } else {
            sendErrorAndClose(ch, "role 必须为 player、controller 或 arena");
            return;
        }

        // 双方就绪后通知两端——用 AtomicBoolean 保证只发一次
        // （player 和 controller 各自握手完成时都会进入此方法，
        //   若不加锁会重复发送 paired 消息）
        if (state.tryNotifyPaired()) {
            String paired = toJson(Map.of("type", "paired", "ok", true, "code", code));
            PairService.Channel player = state.player();
            PairService.Channel controller = state.controller();
            if (player != null) {
                player.sendText(paired);
            }
            if (controller != null) {
                controller.sendText(paired);
            }
            log.info("配对码 {} 双方就绪", code);
        }
    }

    @Override
    public void channelActive(ChannelHandlerContext ctx) {
        // 握手在 channelActive 之后完成，绑定逻辑移到 userEventTriggered(HandshakeComplete)
        ctx.fireChannelActive();
    }

    @Override
    protected void channelRead0(ChannelHandlerContext ctx, WebSocketFrame frame) {
        Channel ch = ctx.channel();
        if (!(frame instanceof TextWebSocketFrame text)) {
            return;
        }
        heartbeatTracker.touch(ch);
        // 旧单人配对码原本从签发起固定 10 分钟过期；正在比赛的活跃通道继续
        // 有输入/心跳时应滑动续期，否则第 10 分钟会无提示地失去转发。
        pairService.touch(new ChannelImpl(ch));
        String payload = text.text();
        try {
            JsonNode node = json.readTree(payload);
            String type = node.path("type").asText("");

            String role = ch.attr(ROLE).get();
            if ("arena".equals(role)) {
                handleArena(ch, node, type);
            } else if ("controller".equals(role) && arenaService.isArenaController(new ChannelImpl(ch))) {
                ArenaService.ClientChannel client = new ChannelImpl(ch);
                switch (type) {
                    case "input" -> arenaService.forwardControllerInput(client, node);
                    case "event" -> arenaService.forwardControllerEvent(client, node);
                    case "ping" -> sendText(ch, toJson(Map.of("type", "pong", "t", node.path("t").asLong())));
                    default -> sendError(ch, "Arena 手柄仅可发送 input/event/ping");
                }
            } else if ("controller".equals(role)) {
                switch (type) {
                    case "input" -> forwardInput(ch, node);
                    case "event" -> forwardEvent(ch, node);
                    case "ping" -> sendText(ch, toJson(
                            Map.of("type", "pong", "t", node.path("t").asLong())));
                    default -> sendError(ch, "手柄仅可发送 input/event/ping");
                }
            } else if ("player".equals(role)) {
                switch (type) {
                    case "ping" -> sendText(ch, toJson(
                            Map.of("type", "pong", "t", node.path("t").asLong())));
                    case "score" -> handleScore(ch, node);
                    case "race_state" -> forwardRaceState(ch, node);
                    default -> sendError(ch, "玩家仅可发送 ping/score/race_state");
                }
            } else {
                sendError(ch, "未识别的连接角色");
            }
        } catch (Exception e) {
            log.warn("处理消息失败: {}", e.getMessage());
            sendError(ch, "消息格式错误");
        }
    }

    /** 同场联机房间协议：全部业务校验与广播在 ArenaService 中完成。 */
    private void handleArena(Channel ch, JsonNode node, String type) {
        ArenaService.ClientChannel client = new ChannelImpl(ch);
        String room = ch.attr(ARENA_ROOM).get();
        String player = ch.attr(ARENA_PLAYER).get();
        if (room == null || player == null) {
            arenaService.sendError(client, "联机会话尚未就绪");
            return;
        }
        try {
            switch (type) {
                case "ping" -> {
                    Map<String, Object> pong = new LinkedHashMap<>();
                    pong.put("type", "pong");
                    pong.put("t", node.path("t").asLong(0));
                    pong.put("serverNow", arenaService.serverNow());
                    sendText(ch, toJson(pong));
                }
                case "ship" -> arenaService.setShip(room, player, node.path("shipId").asText("feisar"));
                case "ready" -> arenaService.setReady(room, player, node.path("ready").asBoolean(false));
                case "prepared" -> arenaService.setPrepared(room, player, node.path("ready").asBoolean(false));
                case "start" -> arenaService.startRace(room, player);
                case "state" -> arenaService.ingestState(room, player, node);
                case "finish" -> arenaService.finish(room, player, node);
                case "retire" -> arenaService.retire(room, player, node.path("reason").asText("DNF"));
                case "rematch" -> arenaService.rematch(room, player);
                case "leave" -> arenaService.leave(room, player);
                case "telemetry" -> arenaService.ingestTelemetry(room, player, node);
                case "item" -> arenaService.useItem(room, player, node);
                default -> arenaService.sendError(client, "未知联机指令: " + type);
            }
        } catch (ApiException e) {
            arenaService.sendError(client, e.getMessage());
        } catch (Exception e) {
            log.warn("联机指令 {} 处理失败: {}", type, e.getMessage());
            arenaService.sendError(client, "联机指令处理失败");
        }
    }

    /**
     * 竞速输入白名单转发：只允许 steer / throttle / brake / airbrake / drift，数值钳制到协议范围，
     * 丢弃客户端夹带的其他字段。旧滑雪协议的 tuck/jump 不再被转发。
     * 30Hz 量级，按通道反向索引 O(1) 直查。
     */
    private void forwardInput(Channel ch, JsonNode node) {
        PairService.PairState state = pairService.lookupByChannel(new ChannelImpl(ch));
        if (state == null) {
            sendError(ch, "未配对");
            return;
        }
        PairService.Channel player = state.player();
        if (player == null) {
            sendError(ch, "玩家未在线");
            return;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("type", "input");
        out.put("seq", Math.max(0, node.path("seq").asInt(0)));
        out.put("steer", round4(clamp(num(node, "steer", 0.0), -1.0, 1.0)));
        out.put("throttle", round4(clamp(num(node, "throttle", 0.0), 0.0, 1.0)));
        out.put("brake", round4(clamp(num(node, "brake", 0.0), 0.0, 1.0)));
        out.put("airbrake", round4(clamp(num(node, "airbrake", 0.0), -1.0, 1.0)));
        out.put("drift", round4(clamp(num(node, "drift", 0.0), 0.0, 1.0)));
        player.sendText(toJson(out));
    }

    /**
     * 玩家 → 手柄的受限遥测下行。手机只用它刷新竞速读数与触发撞击振动；
     * 只转发白名单字段，所有数字钳制，避免把任意玩家负载反射到手柄端。
     */
    private void forwardRaceState(Channel ch, JsonNode node) {
        PairService.PairState state = pairService.lookupByChannel(new ChannelImpl(ch));
        if (state == null) {
            sendError(ch, "未配对");
            return;
        }
        PairService.Channel controller = state.controller();
        if (controller == null) return; // 手柄暂时离线：静默丢弃，不打断 PC 驾驶

        String phase = node.path("phase").asText("racing");
        if (!RACE_PHASES.contains(phase)) phase = "racing";
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("type", "race_state");
        out.put("phase", phase);
        out.put("lap", clampInt(node.path("lap").asInt(0), 0, 20));
        out.put("maxLaps", clampInt(node.path("maxLaps").asInt(3), 1, 20));
        out.put("speed", (int) Math.round(clamp(num(node, "speed", 0.0), 0.0, 2000.0)));
        out.put("shield", (int) Math.round(clamp(num(node, "shield", 100.0), 0.0, 100.0)));
        out.put("driftActive", node.path("driftActive").asBoolean(false));
        out.put("driftCharge", round4(clamp(num(node, "driftCharge", 0.0), 0.0, 1.0)));
        out.put("impact", node.path("impact").asBoolean(false));
        out.put("impactId", clampInt(node.path("impactId").asInt(0), 0, 1_000_000));
        out.put("intensity", round4(clamp(num(node, "intensity", 0.0), 0.0, 1.0)));
        controller.sendText(toJson(out));
    }

    private void forwardEvent(Channel ch, JsonNode node) {
        PairService.PairState state = pairService.lookupByChannel(new ChannelImpl(ch));
        if (state == null) {
            sendError(ch, "未配对");
            return;
        }
        PairService.Channel player = state.player();
        if (player == null) {
            sendError(ch, "玩家未在线");
            return;
        }
        String event = node.path("event").asText("");
        if (!CONTROLLER_EVENTS.contains(event)) {
            sendError(ch, "不支持的手柄事件: " + event);
            return;
        }
        player.sendText(toJson(Map.of("type", "event", "event", event)));
    }

    /** 玩家提交分数：校验 → 入库 → 应答 recordId/best/rank。 */
    private void handleScore(Channel ch, JsonNode node) {
        PairService.PairState state = pairService.lookupByChannel(new ChannelImpl(ch));
        if (state == null) {
            sendError(ch, "未配对");
            return;
        }
        try {
            String token = firstQueryParam(ch, "token");
            if (token == null) {
                sendError(ch, "缺少 token");
                return;
            }
            long userId = Long.parseLong(jwtService.parse(token).getSubject());
            var user = authService.requireUserById(userId);
            String track = node.path("track").asText(null);
            String mode = node.path("mode").asText(null);
            long totalMs = node.path("totalMs").asLong(-1);
            long bestLapMs = node.path("bestLapMs").asLong(-1);
            int topSpeedKph = node.path("topSpeedKph").asInt(-1);
            int boostCount = node.path("boostCount").asInt(-1);
            int collisions = node.path("collisions").asInt(-1);

            var result = gameService.submitScore(user, track, mode, totalMs, bestLapMs,
                    topSpeedKph, boostCount, collisions);
            Map<String, Object> ack = new LinkedHashMap<>();
            ack.put("type", "score_ack");
            ack.put("recordId", result.recordId());
            ack.put("track", result.track());
            ack.put("mode", mode);
            ack.put("best", result.bestTotalMs());
            ack.put("bestTotalMs", result.bestTotalMs());
            ack.put("bestLapMs", result.bestLapMs());
            ack.put("rank", result.rank());
            ack.put("pointsAwarded", result.pointsAwarded());
            ack.put("stars", result.stars());
            ack.put("starsTotal", result.starsTotal());
            ack.put("balanceStars", result.balanceStars());
            sendText(ch, toJson(ack));
        } catch (com.snowrush.common.ApiException e) {
            sendError(ch, e.getMessage());
        } catch (Exception e) {
            log.warn("分数提交失败: {}", e.getMessage());
            sendError(ch, "分数提交失败");
        }
    }

    @Override
    public void channelInactive(ChannelHandlerContext ctx) {
        Channel ch = ctx.channel();
        heartbeatTracker.remove(ch);
        if ("arena".equals(ch.attr(ROLE).get())) {
            String room = ch.attr(ARENA_ROOM).get();
            String player = ch.attr(ARENA_PLAYER).get();
            if (room != null && player != null) {
                arenaService.detach(room, player, new ChannelImpl(ch));
            }
            log.info("联机通道断开: {}", ch);
            return;
        }
        ChannelImpl handle = new ChannelImpl(ch);
        if ("controller".equals(ch.attr(ROLE).get()) && arenaService.isArenaController(handle)) {
            arenaService.detachController(handle);
            log.info("Arena 体感手柄断开: {}", ch);
            return;
        }
        // O(1) 解绑：反向索引直查，再清空该会话中的本通道
        PairService.PairState state = pairService.lookupByChannel(new ChannelImpl(ch));
        if (state != null) {
            if (new ChannelImpl(ch).equals(state.player())) {
                state.clearPlayer();
            }
            if (new ChannelImpl(ch).equals(state.controller())) {
                state.clearController();
            }
        }
        log.info("通道断开: {}", ch);
    }

    @Override
    public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) {
        log.error("网关通道异常", cause);
        ctx.close();
    }

    // ---------- 辅助 ----------

    private String firstQueryParam(Channel ch, String name) {
        Map<String, java.util.List<String>> params = ch.attr(GatewayInitializer.QUERY_PARAMS).get();
        Map<String, String> q = flatten(params);
        return q.get(name);
    }

    private static double num(JsonNode node, String field, double fallback) {
        JsonNode value = node.path(field);
        return value.isNumber() ? value.asDouble() : fallback;
    }

    private static double clamp(double value, double lo, double hi) {
        if (!Double.isFinite(value)) return 0.0;
        return Math.max(lo, Math.min(hi, value));
    }

    private static double round4(double value) {
        return Math.round(value * 10_000.0) / 10_000.0;
    }

    private static int clampInt(int value, int lo, int hi) {
        return Math.max(lo, Math.min(hi, value));
    }

    private static Map<String, String> flatten(Map<String, java.util.List<String>> params) {
        Map<String, String> out = new java.util.HashMap<>();
        if (params != null) {
            params.forEach((k, v) -> {
                if (v != null && !v.isEmpty()) {
                    out.put(k, v.get(0));
                }
            });
        }
        return out;
    }

    private String toJson(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception e) {
            throw new IllegalStateException("JSON 序列化失败", e);
        }
    }

    private void sendText(Channel ch, String text) {
        ch.writeAndFlush(new TextWebSocketFrame(text));
    }

    private void sendError(Channel ch, String message) {
        sendText(ch, toJson(Map.of("type", "error", "message", message)));
    }

    private void sendErrorAndClose(Channel ch, String message) {
        sendError(ch, message);
        ch.close();
    }

    /** 包装 Netty Channel 为 PairService.Channel 接口。 */
    private record ChannelImpl(Channel channel) implements PairService.Channel, ArenaService.ClientChannel {
        @Override
        public void sendText(String text) {
            channel.writeAndFlush(new TextWebSocketFrame(text));
        }

        @Override
        public void close() {
            channel.close();
        }

        @Override
        public boolean equals(Object o) {
            return o instanceof ChannelImpl other && other.channel.equals(channel);
        }

        @Override
        public int hashCode() {
            return channel.hashCode();
        }
    }
}
