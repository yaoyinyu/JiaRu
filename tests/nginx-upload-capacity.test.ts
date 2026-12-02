import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const template = readFileSync(new URL("../deploy/nginx/jiaru.conf", import.meta.url), "utf8");
const proxyTemplate = readFileSync(new URL("../deploy/nginx/jiaru-proxy.inc", import.meta.url), "utf8");
const config = template.replace(/#[^\n]*/g, "");
const proxy = proxyTemplate.replace(/#[^\n]*/g, "");

// 只检查本模板的受限语法与分类表达式，不代替 nginx -t 或真实连接验收。
function noBodyReadPattern(): RegExp {
  const map = config.match(/map\s+"([^"]+)"\s+\$jiaru_upload_client_key\s*\{([^}]+)\}/);
  assert.ok(map, "必须从所有方法、正文头和协议共同生成容量 key");
  assert.equal(map[1], "$request_method:$http_content_length:$http_transfer_encoding:$server_protocol");
  const rules = map[2].split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  assert.equal(rules.length, 2, "只保留默认计数和一条空 key 豁免规则");
  assert.equal(rules[0], "default $binary_remote_addr;");
  const exempt = rules[1].match(/^"~([^"]+)"\s+"";$/);
  assert.ok(exempt, "豁免必须显式产生空 key");
  return new RegExp(exempt[1]);
}

test("Nginx静态守卫：无正文HTTP/1.x安全读取使用空key，可并发访问页面与静态资源", () => {
  const exempt = noBodyReadPattern();
  for (const protocol of ["HTTP/1.0", "HTTP/1.1"]) {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      assert.equal(exempt.test(`${method}:::${protocol}`), true, `${method} ${protocol}`);
    }
  }
});

test("Nginx分类夹具：GET/HEAD等任意方法声明长度或chunked正文均保留容量key", () => {
  const exempt = noBodyReadPattern();
  for (const method of ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE", "TRACE", "CUSTOM"]) {
    for (const [length, encoding] of [["0", ""], ["1", ""], ["12582912", ""], ["", "chunked"], ["1", "chunked"]]) {
      assert.equal(exempt.test(`${method}:${length}:${encoding}:HTTP/1.1`), false, `${method} ${length} ${encoding}`);
    }
  }
});

test("Nginx分类夹具：无长度头的写方法、未知方法以及大小写变体均计数", () => {
  const exempt = noBodyReadPattern();
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "CONNECT", "TRACE", "CUSTOM", "get", "Get", "HEADX"]) {
    assert.equal(exempt.test(`${method}:::HTTP/1.1`), false, method);
  }
});

test("Nginx分类夹具：HTTP/2/3无Content-Length的DATA正文及未知协议没有读取豁免", () => {
  const exempt = noBodyReadPattern();
  for (const protocol of ["HTTP/2.0", "HTTP/3.0", "HTTP/1.2", ""]) {
    for (const method of ["GET", "HEAD", "OPTIONS", "POST"]) {
      assert.equal(exempt.test(`${method}:::${protocol}`), false, `${method} ${protocol}`);
    }
  }
  assert.doesNotMatch(config, /(?:http2|http3)\s+on\s*;|listen[^;]*\b(?:http2|quic)\b/);
  assert.match(template, /主 nginx\.conf\/http 块或同端口 listen 不得继承启用/);
});

test("Nginx静态守卫：上传按真实对端分组，全站使用固定key共享32槽", () => {
  assert.match(config, /map\s+\$jiaru_upload_client_key\s+\$jiaru_upload_global_key\s*\{\s*""\s+"";\s*default\s+jiaru_upload;\s*\}/);
  assert.match(config, /limit_conn_zone\s+\$jiaru_upload_client_key\s+zone=jiaru_upload_per_ip:10m;/);
  assert.match(config, /limit_conn_zone\s+\$jiaru_upload_global_key\s+zone=jiaru_upload_global:1m;/);
  assert.doesNotMatch(config, /limit_conn_zone[^;]*(?:\$host|\$http_x_forwarded_for|\$request_uri|\$uri)/);
});

test("Nginx静态守卫：server级每来源8槽/全站32槽/429由所有代理路径继承", () => {
  const server = config.slice(config.indexOf("ssl_certificate "));
  const firstLocation = server.indexOf("location " );
  assert.ok(firstLocation > 0);
  const inherited = server.slice(0, firstLocation);
  assert.match(inherited, /limit_conn\s+jiaru_upload_per_ip\s+8;/);
  assert.match(inherited, /limit_conn\s+jiaru_upload_global\s+32;/);
  assert.match(inherited, /limit_conn_status\s+429;/);
  const locations = server.slice(firstLocation);
  assert.doesNotMatch(locations, /\blimit_conn(?:_status)?\s/);
  const blocks = [...locations.matchAll(/location\s+([^\s{]+)\s*\{([^{}]*)\}/g)];
  assert.deepEqual(blocks.map(block => block[1]), [
    "/api/auth/", "/api/generate-ai", "/api/generate-seedream", "/api/nail-matte", "/api/", "/",
  ]);
  for (const block of blocks) {
    assert.match(block[2], /proxy_pass\s+http:\/\/127\.0\.0\.1:3000;/, block[1]);
    assert.match(block[2], /include\s+\/etc\/nginx\/snippets\/jiaru-proxy\.inc;/, block[1]);
    assert.doesNotMatch(block[2], /\blimit_except\b/);
  }
});

test("Nginx静态守卫：正文先缓冲，长生成响应仍流式发送且保留320秒合同", () => {
  assert.match(proxy, /proxy_http_version\s+1\.1;/);
  assert.match(proxy, /proxy_request_buffering\s+on;/);
  assert.doesNotMatch(config + proxy, /proxy_request_buffering\s+off;/);
  assert.match(proxy, /proxy_buffering\s+off;/);
  assert.match(proxy, /proxy_read_timeout\s+320s;/);
  assert.match(proxy, /proxy_send_timeout\s+320s;/);
  assert.match(proxy, /client_max_body_size\s+12m;/);
  assert.match(proxy, /client_body_timeout\s+30s;/);
  assert.match(template, /槽持续到响应结束/);
  assert.match(template, /NAT\/CDN 共用对端地址时共享 8 槽/);
});
