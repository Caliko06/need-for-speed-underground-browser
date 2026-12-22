// The game's own cheat flags and the CHEATS row of its main menu (host/cheats.c). The page's side: web/cheats.js.
#pragma once
#include "host.h"

enum { CH_NOS, CH_TORQUE, CH_GRAVITY, CH_SLOWMO, CH_DRIFT, CH_NOTRAFFIC, CH_UNLOCK, CH_MONEY, CH_CODES, CH_WIN, CH_N };

int cheats_on(int id);                  // 1 while that switch is on and allowed here (online play turns some off)
void cheats_tick(Ctx *c);               // every Present: writes the switches into the game, puts back what a switch let go of
void cheats_menu(Ctx *c, int up);       // every Present: the CHEATS row while MU_Main_PC is the screen
int cheats_key(uint8_t dik, int down);  // 1 = the overlay is open (or this press opened it): the game does not get the press
int cheats_button(int b, int down);     // the same for the mouse
int cheats_take_win(void);              // 1 once after WIN RACE was asked for (host/input.c input_finish)
