'use strict';

// HexRush 独立离线版 · 手机手柄本地 HTTPS 证书
//
// 手机浏览器只有在「安全上下文」（HTTPS 或被信任的本机地址）下才开放陀螺仪。
// 桌面版不依赖 Java / OpenSSL，首次配对时用 node-forge 在本机生成一套长期根证书（CA）
// 和一张仅包含当前局域网 IP 的服务器证书；证书和私钥只写入 userData/pairing/certs，
// 打包目录与仓库里不保存任何私钥。
//
// 根证书（公开证书）由手机首次扫码的 HTTP 引导页下载并安装一次；之后电脑换 Wi-Fi /
// 热点、IP 变化时，只用同一张根证书重签服务器证书，手机无需重复安装。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const forge = require('node-forge');

const CA_CERT_FILE = 'local-ca.crt';
const CA_KEY_FILE = 'local-ca.key';
const SERVER_CERT_FILE = 'server.crt';
const SERVER_KEY_FILE = 'server.key';
const SERVER_META_FILE = 'server-meta.json';
const CA_DAYS = 3650;
const SERVER_DAYS = 397; // 现代移动浏览器要求叶证书有效期不超过 398 天

function readFileIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; }
}

function writeSecret(file, content) {
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
}

function normalizeIps(rawIps) {
  const out = [];
  for (const raw of Array.isArray(rawIps) ? rawIps : []) {
    const ip = String(raw || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) continue;
    if (!ip.split('.').every((p) => Number(p) >= 0 && Number(p) <= 255)) continue;
    if (!out.includes(ip)) out.push(ip);
  }
  return out;
}

function normalizeDns(rawDns) {
  const out = [];
  for (const raw of Array.isArray(rawDns) ? rawDns : []) {
    const name = String(raw || '').trim();
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(name)) continue;
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

function randomSerial() {
  return '01' + crypto.randomBytes(12).toString('hex');
}

function createCaMaterial(now) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = randomSerial();
  cert.validity.notBefore = new Date(now - 24 * 60 * 60 * 1000); // 容忍手机/电脑时钟轻微偏差
  cert.validity.notAfter = new Date(now + CA_DAYS * 24 * 60 * 60 * 1000);
  const attrs = [
    { name: 'commonName', value: 'HexRush Local Dev CA' },
    { name: 'organizationName', value: 'HexRush Local' },
    { name: 'countryName', value: 'CN' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
  };
}

function createServerMaterial(caCertPem, caKeyPem, { ips, dns, now }) {
  const caCert = forge.pki.certificateFromPem(caCertPem);
  const caKey = forge.pki.privateKeyFromPem(caKeyPem);
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = randomSerial();
  cert.validity.notBefore = new Date(now - 24 * 60 * 60 * 1000);
  cert.validity.notAfter = new Date(now + SERVER_DAYS * 24 * 60 * 60 * 1000);
  cert.setSubject([
    { name: 'commonName', value: 'HexRush Desktop ' + (ips.find((ip) => ip !== '127.0.0.1') || 'localhost') },
    { name: 'organizationName', value: 'HexRush Local' },
    { name: 'countryName', value: 'CN' },
  ]);
  cert.setIssuer(caCert.subject.attributes);
  const altNames = [];
  for (const value of dns) altNames.push({ type: 2, value });
  for (const ip of ips) altNames.push({ type: 7, ip });
  cert.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return {
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
  };
}

function certIsValidUntil(pem, minRemainingMs, now) {
  try {
    const cert = new crypto.X509Certificate(pem);
    const notAfter = Date.parse(cert.validTo);
    const notBefore = Date.parse(cert.validFrom);
    return Number.isFinite(notAfter) && Number.isFinite(notBefore)
      && now >= notBefore - 10 * 60 * 1000 && notAfter - now > minRemainingMs;
  } catch (e) {
    return false;
  }
}

function publicKeysMatch(cert, privateKey) {
  try {
    const a = cert.publicKey.export({ type: 'spki', format: 'der' });
    const b = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
    return Buffer.compare(a, b) === 0;
  } catch (e) {
    return false;
  }
}

/**
 * 把 pair-certs 生成的服务器证书/私钥/根证书打包成 Java 可直接加载的 PKCS#12。
 * 内嵌局域网主机的 Spring Boot (Tomcat) 与 Netty 网关共用这份 keystore。
 * 使用 3DES 口令加密（JDK 17 开箱即支持）；friendlyName 写成 snowrush，
 * 对应后端配置里的 server.ssl.key-alias。
 *
 * @param {{ serverCertPem: string, serverKeyPem: string, caCertPem: string, password: string, friendlyName?: string }} options
 * @returns {Buffer}
 */
function createPkcs12({ serverCertPem, serverKeyPem, caCertPem, password, friendlyName = 'snowrush' }) {
  if (!serverCertPem || !serverKeyPem || !caCertPem) throw new Error('createPkcs12 需要服务器证书、私钥与根证书');
  if (!password) throw new Error('createPkcs12 需要非空密码');
  const privateKey = forge.pki.privateKeyFromPem(serverKeyPem);
  const cert = forge.pki.certificateFromPem(serverCertPem);
  const caCert = forge.pki.certificateFromPem(caCertPem);
  const pfx = forge.pkcs12.toPkcs12Asn1(privateKey, [cert, caCert], password, {
    algorithm: '3des',
    friendlyName,
    generateLocalKeyId: true,
  });
  return Buffer.from(forge.asn1.toDer(pfx).getBytes(), 'binary');
}

/**
 * 确保证书目录里有一套可用的根证书与覆盖当前局域网 IP 的服务器证书。
 * 复用条件：CA 与服务器证书/私钥都能解析、未过期、且服务器证书的 SAN 覆盖本次所需 IP/主机名。
 * 否则只用原 CA 重签服务器证书（只有 CA 本身缺失/损坏/临期时才重建 CA）。
 *
 * @param {{ dir: string, lanIps?: string[], hostname?: string, now?: number }} options
 * @returns {{ caCertPem: string, serverKeyPem: string, serverCertPem: string, caCertFile: string, regeneratedCa: boolean, regeneratedServer: boolean }}
 */
function ensureCertificates({ dir, lanIps = [], hostname = '', now = Date.now() }) {
  if (!dir) throw new Error('ensureCertificates 需要证书目录');
  fs.mkdirSync(dir, { recursive: true });

  const caCertFile = path.join(dir, CA_CERT_FILE);
  const caKeyFile = path.join(dir, CA_KEY_FILE);
  const serverCertFile = path.join(dir, SERVER_CERT_FILE);
  const serverKeyFile = path.join(dir, SERVER_KEY_FILE);
  const metaFile = path.join(dir, SERVER_META_FILE);
  const wantIps = normalizeIps(['127.0.0.1', ...lanIps]);
  const wantDns = normalizeDns(['localhost', hostname]);

  let caCertPem = readFileIfExists(caCertFile);
  let caKeyPem = readFileIfExists(caKeyFile);
  let regeneratedCa = false;
  const caUsable = () => {
    try {
      const cert = new crypto.X509Certificate(caCertPem);
      const key = crypto.createPrivateKey(caKeyPem);
      if (!cert.ca) return false;
      if (!publicKeysMatch(cert, key)) return false; // 证书公钥与私钥不匹配
      return certIsValidUntil(caCertPem, 30 * 24 * 60 * 60 * 1000, now);
    } catch (e) { return false; }
  };
  if (!caUsable()) {
    const material = createCaMaterial(now);
    caCertPem = material.certPem;
    caKeyPem = material.keyPem;
    writeSecret(caKeyFile, caKeyPem);
    fs.writeFileSync(caCertFile, caCertPem, 'utf8');
    regeneratedCa = true;
  }

  let serverCertPem = readFileIfExists(serverCertFile);
  let serverKeyPem = readFileIfExists(serverKeyFile);
  let meta = null;
  try { meta = JSON.parse(readFileIfExists(metaFile) || 'null'); } catch (e) { meta = null; }
  let serverUsable = false;
  try {
    const cert = new crypto.X509Certificate(serverCertPem);
    const key = crypto.createPrivateKey(serverKeyPem);
    const caPublicKey = new crypto.X509Certificate(caCertPem).publicKey;
    if (publicKeysMatch(cert, key) && cert.verify(caPublicKey) && certIsValidUntil(serverCertPem, 24 * 60 * 60 * 1000, now)) {
      const coveredIps = Array.isArray(meta && meta.ips) ? meta.ips : [];
      const coveredDns = Array.isArray(meta && meta.dns) ? meta.dns : [];
      serverUsable = wantIps.every((ip) => coveredIps.includes(ip)) && wantDns.every((name) => coveredDns.includes(name));
    }
  } catch (e) { serverUsable = false; }

  let regeneratedServer = false;
  if (!serverUsable) {
    const material = createServerMaterial(caCertPem, caKeyPem, { ips: wantIps, dns: wantDns, now });
    serverCertPem = material.certPem;
    serverKeyPem = material.keyPem;
    writeSecret(serverKeyFile, serverKeyPem);
    fs.writeFileSync(serverCertFile, serverCertPem, 'utf8');
    fs.writeFileSync(metaFile, JSON.stringify({ ips: wantIps, dns: wantDns, notBefore: new Date(now - 24 * 60 * 60 * 1000).toISOString(), notAfter: new Date(now + SERVER_DAYS * 24 * 60 * 60 * 1000).toISOString() }, null, 2), 'utf8');
    regeneratedServer = true;
  }

  return { caCertPem, serverKeyPem, serverCertPem, caCertFile, regeneratedCa, regeneratedServer };
}

module.exports = {
  ensureCertificates,
  createPkcs12,
  normalizeIps,
  normalizeDns,
  CA_CERT_FILE,
  CA_KEY_FILE,
  SERVER_CERT_FILE,
  SERVER_KEY_FILE,
  SERVER_META_FILE,
};
