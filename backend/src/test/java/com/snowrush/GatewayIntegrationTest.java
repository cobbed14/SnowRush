package com.snowrush;

import com.snowrush.gateway.GatewayServer;
import com.snowrush.game.PairService;
import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter;
import org.springframework.web.client.RestTemplate;

import java.net.URI;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Netty 网关集成测试：注册 → 申请配对码 → 两端 WS 连接 → paired 通知 →
 * 输入/事件转发 → 心跳 → 分数入库应答。
 */
@ActiveProfiles("test")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = "spring.datasource.url=jdbc:h2:mem:gatewaydb;MODE=MySQL;DB_CLOSE_DELAY=-1")
class GatewayIntegrationTest {

    @LocalServerPort
    int httpPort;
    @Autowired
    GatewayServer gateway;
    @Autowired
    PairService pairService;

    private final RestTemplate rest = quietRest();

    private String registerAndLogin(String username) {
        ResponseEntity<Map> resp = rest.postForEntity(
                "http://localhost:" + httpPort + "/api/auth/register",
                Map.of("username", username, "password", "secret123"), Map.class);
        assertEquals(200, resp.getStatusCode().value());
        return (String) resp.getBody().get("token");
    }

    private String requestPair(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        ResponseEntity<Map> resp = rest.exchange(
                "http://localhost:" + httpPort + "/api/pair",
                HttpMethod.POST, new HttpEntity<>(headers), Map.class);
        assertEquals(200, resp.getStatusCode().value());
        return (String) resp.getBody().get("code");
    }

    private TestClient connect(String role, String code, String token) throws Exception {
        String uri = "ws://localhost:" + gateway.getActualPort() + "/ws?role=" + role
                + "&code=" + code + (token == null ? "" : "&token=" + token);
        TestClient client = new TestClient(URI.create(uri));
        assertTrue(client.connectBlocking(5, TimeUnit.SECONDS), "WS 连接超时");
        return client;
    }

    private static RestTemplate quietRest() {
        RestTemplate t = new RestTemplate();
        t.setErrorHandler(new org.springframework.web.client.ResponseErrorHandler() {
            public boolean hasError(org.springframework.http.client.ClientHttpResponse r) { return false; }
            public void handleError(org.springframework.http.client.ClientHttpResponse r) {}
        });
        return t;
    }

    @Test
    void pairInputForwardingAndScoreAck() throws Exception {
        String token = registerAndLogin("gwuser1");
        String code = requestPair(token);

        TestClient player = connect("player", code, token);
        TestClient controller = connect("controller", code, null);

        // 双方就绪 → paired（发往两端，各消费一次避免残留）
        String paired = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(controller.nextMessage(5, TimeUnit.SECONDS));
        assertNotNull(paired, "玩家应收到 paired 通知");
        assertTrue(paired.contains("\"type\":\"paired\""));
        assertTrue(paired.contains("\"ok\":true"));

        // 竞速手柄输入：越界值被钳制，旧滑雪字段（tuck/jump）不再透传
        controller.send("{\"type\":\"input\",\"seq\":7,\"steer\":-0.35,\"throttle\":1.4,\"brake\":-1,\"airbrake\":0.5,\"drift\":1.4,\"tuck\":0.9,\"jump\":true}");
        String input = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(input);
        assertTrue(input.contains("\"type\":\"input\""), input);
        assertTrue(input.contains("\"seq\":7"), input);
        assertTrue(input.contains("\"steer\":-0.35"), input);
        assertTrue(input.contains("\"throttle\":1.0"), "throttle 应被钳制到 1: " + input);
        assertTrue(input.contains("\"brake\":0.0"), input);
        assertTrue(input.contains("\"airbrake\":0.5"), input);
        assertTrue(input.contains("\"drift\":1.0"), "drift 应钳制到 1: " + input);
        assertFalse(input.contains("tuck"), "滑雪字段不应透传: " + input);
        assertFalse(input.contains("jump"), "滑雪字段不应透传: " + input);

        // 玩家 → 手柄遥测：撞击脉冲与漂移状态应转发，未知字段被丢弃且越界值被钳制
        player.send("{\"type\":\"race_state\",\"phase\":\"racing\",\"lap\":2,\"maxLaps\":3,\"speed\":941.4,\"shield\":72.2,\"driftActive\":true,\"driftCharge\":1.5,\"impact\":true,\"impactId\":3,\"intensity\":0.8,\"cheat\":\"drop-me\"}");
        String raceState = controller.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(raceState, "手柄应收到 race_state: " + raceState);
        assertTrue(raceState.contains("\"type\":\"race_state\""), raceState);
        assertTrue(raceState.contains("\"phase\":\"racing\""), raceState);
        assertTrue(raceState.contains("\"lap\":2"), raceState);
        assertTrue(raceState.contains("\"speed\":941"), raceState);
        assertTrue(raceState.contains("\"shield\":72"), raceState);
        assertTrue(raceState.contains("\"driftActive\":true"), raceState);
        assertTrue(raceState.contains("\"driftCharge\":1.0"), raceState);
        assertTrue(raceState.contains("\"impact\":true"), raceState);
        assertTrue(raceState.contains("\"impactId\":3"), raceState);
        assertTrue(raceState.contains("\"intensity\":0.8"), raceState);
        assertFalse(raceState.contains("cheat"), "race_state 未知字段不应反射给手柄: " + raceState);

        // 手柄不能伪造下行遥测
        controller.send("{\"type\":\"race_state\",\"impact\":true,\"impactId\":99}");
        String forgedState = controller.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(forgedState);
        assertTrue(forgedState.contains("\"type\":\"error\""), "手柄发送 race_state 应被拒绝: " + forgedState);

        // 事件白名单转发：重开、暂停切换
        controller.send("{\"type\":\"event\",\"event\":\"restart\"}");
        String event = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(event);
        assertTrue(event.contains("\"event\":\"restart\""));
        controller.send("{\"type\":\"event\",\"event\":\"toggle-pause\"}");
        String pauseEvent = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(pauseEvent);
        assertTrue(pauseEvent.contains("\"event\":\"toggle-pause\""));
        controller.send("{\"type\":\"event\",\"event\":\"jump\"}");
        String rejectedEvent = controller.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(rejectedEvent);
        assertTrue(rejectedEvent.contains("\"type\":\"error\""), "非竞速事件应被拒绝: " + rejectedEvent);

        // 心跳
        controller.send("{\"type\":\"ping\",\"t\":123}");
        String pong = controller.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(pong);
        assertTrue(pong.contains("\"type\":\"pong\""));
        assertTrue(pong.contains("\"t\":123"));

        // HexGL 完赛遥测提交入库（v9.1 携带 track）
        player.send("{\"type\":\"score\",\"track\":\"neon\",\"mode\":\"circuit\",\"laps\":3,\"totalMs\":200000,\"bestLapMs\":61000,\"topSpeedKph\":946,\"boostCount\":4,\"collisions\":2}");
        String ack = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(ack);
        assertTrue(ack.contains("\"type\":\"score_ack\""), "应收到 score_ack: " + ack);
        assertTrue(ack.contains("\"recordId\":"));
        assertTrue(ack.contains("\"track\":\"neon\""), ack);
        assertTrue(ack.contains("\"best\":200000"), ack);
        assertTrue(ack.contains("\"bestLapMs\":61000"), ack);
        assertTrue(ack.contains("\"rank\":1"), ack);
        assertTrue(ack.contains("\"pointsAwarded\":"), ack);

        player.closeBlocking();
        controller.closeBlocking();
    }

    @Test
    void invalidCodeRejected() throws Exception {
        TestClient client = connect("controller", "9999", null);
        String msg = client.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(msg);
        assertTrue(msg.contains("\"type\":\"error\""));
        client.closeBlocking();
    }

    @Test
    void playerTokenMismatchRejected() throws Exception {
        String tokenA = registerAndLogin("gwuserA");
        String tokenB = registerAndLogin("gwuserB");
        String code = requestPair(tokenB); // B 申请的码

        TestClient player = connect("player", code, tokenA); // A 的 token 连接
        // token 不匹配 → 收到 error 消息并断开，不应配对成功
        String msg = player.nextMessage(3, TimeUnit.SECONDS);
        assertNotNull(msg, "token 不匹配应返回错误消息");
        assertTrue(msg.contains("\"type\":\"error\""), "应收到 error: " + msg);
        player.closeBlocking();
    }

    @Test
    void controllerCannotSendScore() throws Exception {
        String token = registerAndLogin("gwuserC");
        String code = requestPair(token);
        TestClient player = connect("player", code, token);
        TestClient controller = connect("controller", code, null);
        player.nextMessage(5, TimeUnit.SECONDS); // paired

        // paired 消息发往两端，先消费掉手柄端的
        assertNotNull(controller.nextMessage(2, TimeUnit.SECONDS));
        controller.send("{\"type\":\"score\",\"mode\":\"circuit\",\"totalMs\":200000,\"bestLapMs\":61000,\"topSpeedKph\":946,\"boostCount\":4,\"collisions\":2}");
        String resp = controller.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(resp);
        assertTrue(resp.contains("\"type\":\"error\""), "手柄不应允许提交分数: " + resp);

        player.closeBlocking();
        controller.closeBlocking();
    }

    @Test
    void implausibleRaceTelemetryRejectedWithoutRecord() throws Exception {
        String token = registerAndLogin("gwuserE");
        String code = requestPair(token);
        TestClient player = connect("player", code, token);
        TestClient controller = connect("controller", code, null);
        assertNotNull(player.nextMessage(5, TimeUnit.SECONDS));
        assertNotNull(controller.nextMessage(5, TimeUnit.SECONDS));

        // 最快单圈 60s，但三圈总用时仅 150s，与赛制圈数矛盾
        player.send("{\"type\":\"score\",\"mode\":\"circuit\",\"totalMs\":150000,\"bestLapMs\":60000,\"topSpeedKph\":946,\"boostCount\":4,\"collisions\":2}");
        String error = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(error);
        assertTrue(error.contains("\"type\":\"error\""), error);
        assertTrue(error.contains("最快单圈与总用时矛盾"), error);

        // 旧滑雪成绩格式缺少竞速字段，应被拒绝
        player.send("{\"type\":\"score\",\"mode\":\"time\",\"score\":120,\"timeMs\":45000,\"distanceM\":800,\"coins\":12}");
        String legacy = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(legacy);
        assertTrue(legacy.contains("\"type\":\"error\""), legacy);

        player.closeBlocking();
        controller.closeBlocking();
    }

    @Test
    void controllerReconnectGetsPairedAgainAndCanDrive() throws Exception {
        String token = registerAndLogin("gwuserF");
        String code = requestPair(token);
        TestClient player = connect("player", code, token);
        TestClient controller1 = connect("controller", code, null);
        assertNotNull(player.nextMessage(5, TimeUnit.SECONDS));
        assertNotNull(controller1.nextMessage(5, TimeUnit.SECONDS));

        controller1.closeBlocking();
        waitUntil(() -> pairService.lookup(code) != null && pairService.lookup(code).controller() == null,
                "网关应感知手柄断开并清理通道");

        // 手机自动重连：后端必须再次下发 paired，否则手柄会卡在 PAIRING 反复超时。
        TestClient controller2 = connect("controller", code, null);
        String pairedPhone = controller2.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(pairedPhone, "重连手柄必须收到 paired");
        assertTrue(pairedPhone.contains("\"type\":\"paired\""), pairedPhone);
        assertTrue(pairedPhone.contains("\"ok\":true"), pairedPhone);
        String pairedPc = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(pairedPc, "PC 也应收到新一次 paired 以刷新状态");
        assertTrue(pairedPc.contains("\"ok\":true"), pairedPc);

        controller2.send("{\"type\":\"input\",\"seq\":1,\"steer\":0.25,\"throttle\":1,\"brake\":0,\"airbrake\":0}");
        String input = player.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(input, "新手机通道的输入必须继续转发给原 PC");
        assertTrue(input.contains("\"throttle\":1.0"), input);
        assertTrue(input.contains("\"steer\":0.25"), input);

        player.closeBlocking();
        controller2.closeBlocking();
    }

    @Test
    void playerReconnectGetsPairedAndReceivesPhoneInput() throws Exception {
        String token = registerAndLogin("gwuserG");
        String code = requestPair(token);
        TestClient player1 = connect("player", code, token);
        TestClient controller = connect("controller", code, null);
        assertNotNull(player1.nextMessage(5, TimeUnit.SECONDS));
        assertNotNull(controller.nextMessage(5, TimeUnit.SECONDS));

        player1.closeBlocking();
        waitUntil(() -> pairService.lookup(code) != null && pairService.lookup(code).player() == null,
                "网关应感知 PC 断开");

        TestClient player2 = connect("player", code, token);
        String pairedPc = player2.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(pairedPc, "重连 PC 必须收到 paired");
        assertTrue(pairedPc.contains("\"ok\":true"), pairedPc);
        String pairedPhone = controller.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(pairedPhone, "仍在线的手柄应获知 PC 已回来");
        assertTrue(pairedPhone.contains("\"ok\":true"), pairedPhone);

        controller.send("{\"type\":\"input\",\"seq\":2,\"steer\":0,\"throttle\":0.5,\"brake\":0,\"airbrake\":0}");
        String input = player2.nextMessage(5, TimeUnit.SECONDS);
        assertNotNull(input);
        assertTrue(input.contains("\"throttle\":0.5"), input);

        player2.closeBlocking();
        controller.closeBlocking();
    }

    private static void waitUntil(java.util.function.BooleanSupplier condition, String message) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 3000;
        while (System.currentTimeMillis() < deadline) {
            if (condition.getAsBoolean()) return;
            Thread.sleep(25);
        }
        fail(message);
    }

    @Test
    void pairedNotificationSentOnlyOnce() throws Exception {
        // 回归：player 和 controller 各自握手完成时都会进入 bindAndPair，
        // 若不加原子保护，paired 消息会发两次。验证只收到一次。
        String token = registerAndLogin("gwuserD");
        String code = requestPair(token);
        TestClient player = connect("player", code, token);
        TestClient controller = connect("controller", code, null);

        // 消费第一条 paired
        assertNotNull(player.nextMessage(5, TimeUnit.SECONDS));
        assertNotNull(controller.nextMessage(5, TimeUnit.SECONDS));

        // 短暂等待后不应有第二条 paired
        String extra = player.nextMessage(1, TimeUnit.SECONDS);
        assertNull(extra, "不应收到重复的 paired 消息: " + extra);

        player.closeBlocking();
        controller.closeBlocking();
    }

    /** 极简 WS 客户端：线程安全收集收到的文本消息。 */
    static class TestClient extends WebSocketClient {
        private final CopyOnWriteArrayList<String> messages = new CopyOnWriteArrayList<>();

        TestClient(URI uri) {
            super(uri);
        }

        @Override
        public void onOpen(ServerHandshake hs) {}

        @Override
        public void onMessage(String msg) {
            messages.add(msg);
        }

        @Override
        public void onClose(int code, String reason, boolean remote) {}

        @Override
        public void onError(Exception e) {}

        String nextMessage(long timeout, TimeUnit unit) throws InterruptedException {
            long deadline = System.nanoTime() + unit.toNanos(timeout);
            while (System.nanoTime() < deadline) {
                if (!messages.isEmpty()) {
                    return messages.remove(0);
                }
                Thread.sleep(50);
            }
            return messages.isEmpty() ? null : messages.remove(0);
        }
    }
}
