// Cheats: switches the page (web/cheats.js) and the CHEATS row of the main menu share. The page only sets bits in `want`; the game
// thread writes the game at each Present, so no guest memory is touched from the browser's thread. Speed.exe (capstone, V):
//   car+0x40+{0x3b0 tank, 0x3b8 left, 0x3bc stamp}  nitrous in ticks of 1/4000 s. 0x465430: burning while [0x73ad34] - stamp <= left;
//               0x465530 takes the elapsed ticks off when it ends. [0x7000e8] is NOT infinite nitrous: it ships as 1 (hold to burn).
//   0x700024    float 1.05, one reader 0x46d01b: engine torque of every car whose Engine+0x74 is set, rivals included.
//   0x7000ac    float 9.8, gravity: 0x4638f5 (slope force), 0x463c51 (wheel load), 0x585ae7 (body, -g * mass).
//   [0x7361f8]+0x2e0  time scale (1.0 at rest, 0x41f856), multiplied into the race's step at 0x4202f1; 0x420050 sets it for the jump camera.
//   0x735fa0    drift handling outside Drift: what the shipped code "slidingwithstyle" flips (0x59e4c0); 0x4607b1 and the physics read it,
//               0x43b913 clears it after a race, so it is written again at each Present.
//   track row +0xc0..0xc7  traffic count by direction and level; AddTrafficCars 0x4b3ac0 skips its loop on 0 (0x4b3b11).
//   0x735ec1    unlock everything (docs/re/unlock.md), through host/win32.c unlock_tick so all profiles keep working.
//   0x73440c    MoneyCheat: GetCash 0x5a1520 answers 1e9 and CanPlayerPurchasePart 0x508510 passes.
//   0x706918    the 29 typed codes, 0x34 each: text, kind +0x20, value +0x24, active +0x30 (0x59e4a1 sets it, 0x59e59f reads it).
// Shops still charge real cash with 0x735ec1 / 0x73440c on, and the autosave would keep a negative balance: cash never goes down meanwhile.
#include <string.h>
#include "cheats.h"
#include "crowd.h"
#include "mc.h"                         // input_release_game
#include "mp.h"
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

#define NOS_TANK 0x3f0u                 // car + 0x40 + 0x3b0
#define NOS_LEFT 0x3f8u
#define NOS_STAMP 0x3fcu
#define CLOCK 0x73ad34u
#define TORQUE 0x700024u
#define GRAVITY 0x7000acu
#define DRIFT_FLAG 0x735fa0u
#define MONEY_FLAG 0x73440cu
#define CODES 0x706918u
#define CODE_STRIDE 0x34u
#define CODE_N 27                       // 0..19 cars, 20..22 parts, 23..26 tracks; 27 is the drift flip, 28 a preset car
#define CASH 0x76026cu
#define SPENT 0x760274u
#define CHEATS_HASH 0x48434e52u         // "RNCH": 0x4b33db knows no such button and leaves by 0x4b3769, doing nothing

// scope: race = live in a race, next = from the next race, profile = shops and career can save what it lets you do.
// solo: 2 = off with anybody else online (clock, result), 1 = off in an online race.
static const struct { const char *id, *scope; int action, solo; } info[CH_N] = {
    [CH_NOS] = {"nos", "race", 0, 1}, [CH_TORQUE] = {"torque", "race", 0, 1}, [CH_GRAVITY] = {"gravity", "race", 0, 1},
    [CH_SLOWMO] = {"slowmo", "race", 0, 2}, [CH_DRIFT] = {"drift", "race", 0, 1}, [CH_NOTRAFFIC] = {"notraffic", "next", 0, 1},
    [CH_UNLOCK] = {"unlock", "profile", 0, 0}, [CH_MONEY] = {"money", "profile", 0, 0}, [CH_CODES] = {"codes", "session", 0, 0},
    [CH_WIN] = {"win", "profile", 1, 2},
};
static uint32_t want, win, open_now;    // written by the page's thread

static int blocked(int id) { return info[id].solo && (((mp_active() || rn_net_on()) && !crowd_on) || (crowd_on && info[id].solo == 2)); }
int cheats_on(int id) { return (__atomic_load_n(&want, __ATOMIC_ACQUIRE) >> id & 1) && !blocked(id); }
int cheats_take_win(void) { return (int)__atomic_exchange_n(&win, 0, __ATOMIC_ACQ_REL); }

// 1 = on (or the action was taken), 0 = off, -1 = no such cheat, -2 = not while playing online.
EMSCRIPTEN_KEEPALIVE int rn_cheats_toggle(int id) {
    if (id < 0 || id >= CH_N) return -1;
    if (blocked(id)) return -2;
    if (info[id].action) { __atomic_store_n(&win, 1, __ATOMIC_RELEASE); return 1; }
    return (int)(__atomic_xor_fetch(&want, 1u << id, __ATOMIC_ACQ_REL) >> id & 1);
}
// bits 0..CH_N-1 = on, bits 16.. = blocked now (online), bit 31 = in a race.
EMSCRIPTEN_KEEPALIVE uint32_t rn_cheats_state(void) {
    uint32_t s = (uint32_t)(rn_flow >> 8 == 6) << 31;
    for (int i = 0; i < CH_N; i++) s |= (uint32_t)cheats_on(i) << i | (uint32_t)blocked(i) << (16 + i);
    return s;
}
// JSON, NUL-terminated: [{"id":"nos","scope":"race","action":0},...]; the index is the number the other calls take.
EMSCRIPTEN_KEEPALIVE uint32_t rn_cheats_list(void) {
    static char json[1024];
    if (!json[0]) {
        int n = 0;
        for (int i = 0; i < CH_N; i++)
            n += snprintf(json + n, sizeof json - n, "%c{\"id\":\"%s\",\"scope\":\"%s\",\"action\":%d}", i ? ',' : '[', info[i].id, info[i].scope, info[i].action);
        snprintf(json + n, sizeof json - n, "]");
    }
    return (uint32_t)(uintptr_t)json;
}
// The overlay tells the engine it is open (1) or closed (0); -1 only asks. While open no key press reaches the game.
EMSCRIPTEN_KEEPALIVE int rn_cheats_open(int on) {
    if (on >= 0) __atomic_store_n(&open_now, (uint32_t)(on != 0), __ATOMIC_RELEASE);
    return (int)__atomic_load_n(&open_now, __ATOMIC_ACQUIRE);
}

static uint32_t player_car(Ctx *c) {    // the car list's entry whose driver kind is 1, as host/nav.c
    uint32_t h = ld(c, 0x7361f8, 4);
    if (!h || h >= GUEST_MEM - 0x1000) return 0;
    for (uint32_t r = ld(c, h, 4), k = 0; r && r != h && r < GUEST_MEM - 0x1000 && k < 200; r = ld(c, r, 4), k++) {
        uint32_t e = ld(c, r + 0x14, 4);
        if (e && e < GUEST_MEM - 16 && ld(c, e + 4, 4) == 1) return r;
    }
    return 0;
}
// A float of the exe while on; its own value again once, when let go.
static void hold_f(Ctx *c, uint32_t at, float v, int on, float *was, int *held) {
    if (on && !*held) *was = ldf(c, at), *held = 1;
    if (on) stf(c, at, v);
    else if (*held) stf(c, at, *was), *held = 0;
}
static void no_traffic(Ctx *c, int on) {
    static uint8_t was[64][8];
    static uint32_t rows, n;            // the table the counts were taken from
    uint32_t t = ld(c, 0x736168, 4), m = ld(c, 0x73616c, 4);
    if (m > 64) m = 64;
    if (rows && rows != t) rows = 0;    // loaded again: its counts are the shipped ones
    if (on && !rows && t && m) {
        for (uint32_t i = 0; i < m; i++) memcpy(was[i], G(t + 0xfc * i + 0xc0), 8), memset(G(t + 0xfc * i + 0xc0), 0, 8);
        rows = t, n = m;
    } else if (!on && rows) {
        for (uint32_t i = 0; i < n; i++) memcpy(G(rows + 0xfc * i + 0xc0), was[i], 8);
        rows = 0;
    }
}
static void codes(Ctx *c, int on) {
    static uint8_t was[CODE_N];
    static int held;
    if (on == held) return;
    for (uint32_t i = 0; i < CODE_N; i++) {
        uint8_t *a = c->mem + CODES + CODE_STRIDE * i + 0x30;
        if (on) was[i] = *a, *a = 1; else *a = was[i];
    }
    held = on;
}
static void cash_floor(Ctx *c, int on) {
    static int held;
    static uint32_t cash, spent;
    static char who[13];
    if (!on) { held = 0; return; }
    if (held && !memcmp(who, G(0x7588c4), sizeof who) && (int32_t)ld(c, CASH, 4) < (int32_t)cash) { st(c, CASH, cash, 4), st(c, SPENT, spent, 4); return; }
    memcpy(who, G(0x7588c4), sizeof who);
    cash = ld(c, CASH, 4), spent = ld(c, SPENT, 4), held = 1;
}
void cheats_tick(Ctx *c) {
    static uint32_t said, slow_mgr;
    static int torque_held, gravity_held, drift_held, money_held, was_open;
    static float torque, gravity;
    uint32_t s = rn_cheats_state() & 0xffff;
    int open = rn_cheats_open(-1), race = rn_flow >> 8 == 6;
    if (open && !was_open) input_release_game();     // a gas or a wheel still held must not drive on under the overlay
    was_open = open;
    if (s != said) rn_log("cheats: %03x -> %03x (frame %u, flow %u/%u)", said, s, rn_telem.presents, rn_flow >> 8, rn_flow & 0xff), said = s;
    uint32_t car = race && cheats_on(CH_NOS) ? player_car(c) : 0;
    if (car) {
        uint32_t tank = ld(c, car + NOS_TANK, 4), stamp = ld(c, car + NOS_STAMP, 4);
        st(c, car + NOS_LEFT, tank, 4);              // a car without a kit has tank 0 and stays without
        if (tank && stamp && stamp != 0x7fffffff) st(c, car + NOS_STAMP, ld(c, CLOCK, 4), 4);
    }
    hold_f(c, TORQUE, 2.1f, cheats_on(CH_TORQUE), &torque, &torque_held);
    hold_f(c, GRAVITY, 3.5f, cheats_on(CH_GRAVITY), &gravity, &gravity_held);
    uint32_t mgr = race ? ld(c, 0x7361f8, 4) : 0;
    if (mgr >= GUEST_MEM - 0x1000) mgr = 0;
    if (mgr && cheats_on(CH_SLOWMO)) stf(c, mgr + 0x2e0, 0.4f), slow_mgr = mgr;   // +0x2e4 stays the jump camera's: its end puts 1.0 back for one frame
    else {
        if (slow_mgr && slow_mgr == mgr) stf(c, mgr + 0x2e0, 1.0f);
        slow_mgr = 0;                                // the race that had it is gone: nothing to put back
    }
    int on = cheats_on(CH_DRIFT);
    if (on) st(c, DRIFT_FLAG, 1, 4), drift_held = 1;
    else if (drift_held) st(c, DRIFT_FLAG, 0, 4), drift_held = 0;
    on = cheats_on(CH_MONEY);
    if (on != money_held) st(c, MONEY_FLAG, (uint32_t)on, 1), money_held = on;
    no_traffic(c, cheats_on(CH_NOTRAFFIC));
    codes(c, cheats_on(CH_CODES));
    cash_floor(c, cheats_on(CH_UNLOCK) || cheats_on(CH_MONEY));
}

// ---- the CHEATS row: a clone of STATISTICS, added at the first Present of the screen ----
static uint32_t row_now;                // our button while it is the current one
static uint32_t rd(Ctx *c, uint32_t a) { return ld(c, a, 4); }
static float row_y(Ctx *c, uint32_t obj) { return ldf(c, rd(c, obj + 0x2c) + 32); }
static void add_f(Ctx *c, uint32_t a, float d) { stf(c, a, ldf(c, a) + d); }
static void shift_y(Ctx *c, uint32_t obj, float delta) {     // host/mode_menu.c shift_y: the row and every script that moves it
    add_f(c, rd(c, obj + 0x2c) + 32, delta);
    for (uint32_t s = rd(c, obj + 0x4c); s; s = rd(c, s + 4)) {
        uint32_t frames = rd(c, s + 0x20), n = rd(c, s + 0x1c);
        for (uint32_t i = 0; i < n; i++) {
            uint32_t f = frames + i * 0x38;
            if (ld(c, f, 1) != 4 || ld(c, f + 7, 1) != 7) continue;
            if (ld(c, f + 0x2c, 1)) {                        // keys shared with another object: take our own copy first
                uint32_t owner = rd(c, f + 0x30);
                while (ld(c, owner + 4, 1)) owner = rd(c, owner + 8);
                uint8_t header[0x14]; memcpy(header, G(f), sizeof header);
                c->r[EAX] = owner - 0x28;
                call_guest_cdecl(c, 0x4fcb20, 1, &f);
                memcpy(G(f), header, sizeof header);
            }
            add_f(c, f + 0x1c, delta);
            for (uint32_t k = rd(c, f + 0x30); k; k = rd(c, k + 4)) add_f(c, k + 0x14, delta);
        }
    }
}
static void add_row(Ctx *c, uint32_t pkg) {
    uint32_t n = rd(c, pkg + 0x88), old = rd(c, pkg + 0x84), src = 0, last = 0, deep = 0;
    if (!old || n < 2 || n > 12) return;
    for (uint32_t i = 0; i < n; i++) if (rd(c, rd(c, old + 4 * i) + 0x10) == CHEATS_HASH) return;
    // STATISTICS by hash in the draw list, not in the button array: Lite takes it out of the array (host/mode_menu.c).
    for (uint32_t o = rd(c, pkg + 0x40), k = 0; o && k < 4096 && !src; o = rd(c, o + 4), k++) if (rd(c, o + 0x10) == 0xf20e404a) src = o;
    for (uint32_t i = 0; i < n && !src; i++) if (rd(c, rd(c, old + 4 * i) + 0x10) == 0xf20e404a) src = rd(c, old + 4 * i);
    if (!src) return;
    float y[12], y0 = 1e9f, y1 = -1e9f, from = row_y(c, src);
    for (uint32_t i = 0; i < n; i++) {
        y[i] = row_y(c, rd(c, old + 4 * i));
        if (y[i] < y0) y0 = y[i];
        if (y[i] > y1) y1 = y[i], last = i;
    }
    c->r[ECX] = src;
    uint32_t obj = call_guest(c, 0x5009a0, 1, &deep);
    if (!obj) return;
    st(c, obj + 0x10, CHEATS_HASH, 4);
    uint32_t name = guest_alloc(16); strcpy(G(name), "RN_CHEATS");
    guest_free(rd(c, obj + 0x14)); st(c, obj + 0x14, name, 4);
    memcpy(G(rd(c, obj + 0x2c)), G(rd(c, src + 0x2c)), rd(c, src + 0x30));
    // The rows keep their top and bottom and close up; CHEATS goes in just above the last one.
    for (uint32_t i = 0; i < n; i++) {
        int rank = 0;
        for (uint32_t k = 0; k < n; k++) rank += y[k] < y[i];
        if (i == last) rank++;
        shift_y(c, rd(c, old + 4 * i), y0 + (y1 - y0) * (float)rank / (float)n - y[i]);
    }
    shift_y(c, obj, y0 + (y1 - y0) * (float)(n - 1) / (float)n - from);
    uint32_t next = rd(c, src + 4);
    st(c, obj + 4, next, 4); st(c, obj + 8, src, 4); st(c, src + 4, obj, 4);
    if (next) st(c, next + 8, obj, 4); else st(c, pkg + 0x44, obj, 4);
    st(c, pkg + 0x3c, rd(c, pkg + 0x3c) + 1, 4);
    uint32_t more = guest_alloc((n + 1) * 4);
    memcpy(G(more), G(old), last * 4);
    st(c, more + last * 4, obj, 4);
    memcpy(G(more + (last + 1) * 4), G(old + last * 4), (n - last) * 4);
    st(c, pkg + 0x84, more, 4); st(c, pkg + 0x88, n + 1, 4); guest_free(old);
    uint32_t text = guest_alloc(32); strcpy(G(text), "CHEATS");
    c->r[EAX] = obj; call_guest_cdecl(c, 0x4f68a0, 1, &text); guest_free(text);
    rn_log("cheats menu: added CHEATS object=%08x at %u of %u, y %.0f..%.0f", obj, last, n + 1, y0, y1);
}
void cheats_menu(Ctx *c, int up) {
    static uint32_t lit;
    if (!up || rn_net_on()) { lit = row_now = 0; return; }
    uint32_t saved[8], name = 0x6c2b6c; memcpy(saved, c->r, sizeof saved);   // "MU_Main_PC.fng"
    c->r[EAX] = name;
    uint32_t pkg = call_guest(c, 0x4f65d0, 0, NULL);
    if (pkg) {
        add_row(c, pkg);
        uint32_t cur = call_guest_cdecl(c, 0x4f64d0, 1, &name), now = cur && rd(c, cur + 0x10) == CHEATS_HASH ? cur : 0;
        if (now != lit && (now || cur)) {            // "Highlight" : "Idle", as city_focus
            uint32_t a[2] = {now ? 0x6c6d70u : 0x6c619cu, 1};
            c->r[EDI] = now ? now : lit; call_guest_cdecl(c, 0x4f6b70, 2, a);
            lit = now;
        }
        row_now = now;
    }
    memcpy(c->r, saved, sizeof saved);
}
static void ask_open(void) {
    rn_log("cheats menu: accept -> rnCheats.open");
#ifdef __EMSCRIPTEN__
    MAIN_THREAD_ASYNC_EM_ASM({ window.rnCheats && window.rnCheats.open(); });
#endif
}
int cheats_key(uint8_t dik, int d) {
    if (!d) return 0;                                // a release always goes through: no key stays down
    if (rn_cheats_open(-1)) return 1;
    if (row_now && (dik == 0x1c || dik == 0x9c)) { ask_open(); return 1; }
    return 0;
}
int cheats_button(int b, int d) {
    if (!d) return 0;
    if (rn_cheats_open(-1)) return 1;
    if (row_now && b == 0) ask_open();               // the click still goes to the game, which knows no such button
    return 0;
}
