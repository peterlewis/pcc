#!/usr/bin/env bash
# Rebuild the byte-faithful clock4 WASM emulator -> ../clock-fw.mjs
# Builds ENTIRELY FROM SOURCE (no committed .o): compiles the firmware objects
# (astro / zonedetect from the clock4-megabuild submodule) + the emulator shims
# (emu_data / hal_behav / stm32_shim) + main_wrap.c (which #includes the real
# firmware main.c), then links to a SINGLE_FILE ES module. Run from phase1/.
# Needs emscripten (emcc) on PATH and the clock4-megabuild submodule checked out.
set -euo pipefail
cd "$(dirname "$0")"

# Firmware source. Honor an explicit FW= override (feature branches / testing — point it at a
# .../mk4-time dir); else prefer the pinned submodule (web/emu/firmware, used by CI); else the
# local clock4-megabuild dev worktree. The submodule + worktree paths give byte-identical WASM.
if   [ -n "${FW:-}" ] && [ -d "$FW" ];            then :   # explicit override
elif [ -d ../firmware/mk4-time ];                 then FW=../firmware/mk4-time
elif [ -d ../../../clock4-megabuild/mk4-time ];   then FW=../../../clock4-megabuild/mk4-time
else echo "ERROR: firmware source not found — run: git submodule update --init web/emu/firmware" >&2; exit 1; fi
echo "firmware source: $FW"
INCS=(
  -I.                        # shim_redirect.h
  -Icmsis-shim               # shadows CMSIS asm intrinsics — must precede real CMSIS/Include
  -I"$FW/Core/Src"           # main.c (#included by main_wrap.c) + astro.c
  -I"$FW/Core/Inc"
  -I"$FW/Drivers/STM32L4xx_HAL_Driver/Inc"
  -I"$FW/Drivers/CMSIS/Device/ST/STM32L4xx/Include"
  -I"$FW/Drivers/CMSIS/Include"
  -I"$FW/FATFS/App" -I"$FW/FATFS/Target"
  -I"$FW/Middlewares/Third_Party/FatFs/src"
  -I"$FW/USB_DEVICE/App" -I"$FW/USB_DEVICE/Target"
  -I"$FW/Middlewares/ST/STM32_USB_Device_Library/Core/Inc"
  -I"$FW/Middlewares/ST/STM32_USB_Device_Library/Class/CDC/Inc"
)
DEFS=(-DSTM32L476xx -DUSE_HAL_DRIVER -DUSE_FULL_LL_DRIVER)

EXPORTS='["_emu_boot","_emu_boot_cold","_emu_tick","_emu_poll","_emu_now","_emu_mode","_emu_mode_id",
"_emu_button1","_emu_button2","_emu_enable_mode","_emu_set_pos","_emu_set_adc","_emu_set_dac",
"_emu_daterow","_emu_bufb","_emu_bufc_low","_emu_bufc_high","_emu_MODE_LST","_emu_MODE_SOLAR",
"_emu_link_start","_emu_link_log","_emu_link_length","_emu_link_clear","_emu_link_receive","_emu_resets","_emu_main_pass","_emu_colon_level","_emu_calibrated","_emu_set_lptim","_emu_rowbuf","_emu_set_vbat","_emu_set_die_temp",
"_emu_feed_nmea","_emu_pps","_emu_pendsv","_emu_pendsv_pending","_emu_force_holdover","_emu_force_holdover2",
"_emu_set_vbus","_emu_config_line","_emu_set_tz_offset","_emu_tz_offset",
"_emu_colon_mode","_emu_colon_civil","_emu_colon_alt","_emu_colon_step",
"_emu_MODE_UNIX","_emu_MODE_ISO_ORDINAL","_emu_MODE_ISO_WEEK","_emu_MODE_WEEKDAY",
"_emu_MODE_MOON","_emu_MODE_GRID","_emu_MODE_LATLON","_emu_MODE_SUN",
"_emu_MODE_JULIAN_DATE","_emu_MODE_MODIFIED_JD","_emu_pmtxts_line",
"_emu_register_file","_emu_load_zone","_emu_offset_at","_emu_set_systick","_emu_set_dwt","_emu_zone_from_pos",
"_emu_flags","_emu_data_valid","_emu_had_pps","_emu_since_pps","_emu_since_cal","_emu_satcount","_emu_digit_fade","_emu_holdover_u_us","_emu_told_state","_emu_told_temp","_emu_told_hse","_emu_told_lse","_emu_told_crystal","_emu_told_calibration","_emu_told_adev","_emu_tc_probe","_emu_config_done","_emu_tc_fill","_emu_tc_refit","_emu_cuckoo_active","_emu_cuckoo_level","_emu_cuckoo_set","_emu_MODE_CUCKOO_SHOWCASE","_emu_adev_reset","_emu_adev_push","_emu_adev_push_dwt","_emu_adev_valid","_emu_adev_reduce","_emu_adev_sigma","_emu_adev_noctave","_emu_MODE_ADEV","_emu_adev_line","_emu_hdev_line","_emu_render_mode","_emu_MODE_STAR","_emu_star_line","_emu_lst","_emu_set_pos","_emu_star_count","_emu_star_ra","_emu_star_dec","_emu_star_pmra","_emu_star_pmdec","_emu_star_ra_now","_emu_star_dec_now","_emu_star_refresh","_emu_star_from_card","_emu_load_stars","_emu_star_max_mag","_emu_star_name","_emu_menu_event","_emu_menu_tick","_emu_menu_layer","_emu_menu_text","_emu_menu_idx","_emu_menu_section","_emu_menu_modecount","_emu_record_mode","_emu_mode_enabled","_emu_astro_set","_emu_astro_noon","_emu_dark_civ","_emu_dark_nau","_emu_dark_ast_dusk","_emu_dark_ast_dawn","_emu_dark_flags","_emu_tc_learn","_emu_tc_apply","_emu_set_tc","_emu_seg_balance","_emu_colon_balance","_emu_set_balance","_emu_colon_scale","_emu_set_colon_anchors","_emu_colon_mode","_emu_colon_preview","_emu_ee_reset","_emu_ee_load","_emu_ee_commit","_emu_ee_apply","_emu_ovr_clear","_emu_ovr_valid","_emu_set_mtime","_emu_cfg_defined","_emu_brightness","_emu_set_brightness","_emu_ee_peek","_emu_ee_poke","_emu_settings_attach","_emu_settings_host_write","_emu_ee_backing","_emu_ee_sfile_state","_emu_ee_next","_emu_menu_dirty","_emu_menu_val","_emu_factory_reset","_emu_factory_reset_pending","_emu_factory_reset_step","_emu_set_uart_ready","_emu_set_pps","_emu_ee2_reset","_emu_ee2_load","_emu_ee2_commit","_emu_ee2_peek","_emu_ee2_poke","_emu_tc_persist_set","_emu_tc_persist_get","_emu_tc_seed_flag","_emu_cfg_tc_defined","_emu_tc_forget","_emu_tc_model_dirty","_emu_tc_model_check","_emu_tc_model_supported","_emu_tc_set_model","_emu_tc_clear_model","_emu_tc_seed_boot","_emu_tc2_probe","_emu_pmbrit_line","_emu_cdc_take","_emu_cdc_busy_next","_emu_usb_host","_emu_dac_step","_emu_dac_target","_emu_set_colon_scale","_emu_brit_report","_emu_cuckoo_setting","_emu_check_delayed_rules","_emu_set_lse_cal","_emu_count_mode","_emu_settings_rdfault","_emu_display_on","_emu_menu_dump_line","_emu_read_config","_emu_zone_looked_up","_emu_cfg_rows","_emu_cfg_row_key","_emu_cfg_peek","_emu_file_mtime","_emu_file_remove","_emu_config_reads","_emu_fh_reset","_emu_temp_convert","_emu_temp_feed","_emu_temp_set","_emu_temp_f","_emu_temp_reset","_emu_fw_set","_emu_tc_persist_step","_emu_fw_power_cycle","_emu_fw_stored_count","_emu_fw_stored_var","_emu_fw_dirty","_emu_ee2_gen","_emu_uptime","_emu_tc_housekeeping","_emu_fw_count","_emu_fw_var","_emu_fw_used","_emu_fh_edge","_emu_fh_missed_edge","_emu_fh_estimate","_emu_fh_blocks","_emu_fh_temp","_emu_fh_second","_emu_fh_steering","_emu_fh_disp_ppm","_emu_tc_dump_start","_emu_tc_dump_next","_emu_wdt_power_on","_emu_wdt_boot","_emu_wdt_poll","_emu_wdt_tag","_emu_wdt_advance","_emu_wdt_get","_emu_wdt_dump_line","_emu_systick_pend","_emu_systick_pending","_emu_subms","_emu_pps_subms","_emu_uwtick","_emu_freq_hold","_emu_disk_attach","_emu_disk_file_len","_emu_disk_file","_emu_disk_dir","_emu_flash_size","_emu_flash_export","_emu_flash_import","_emu_flash_cut","_emu_flash_op_count","_emu_power_lost_now","_emu_cw_step","_emu_cw_busy","_emu_cw_take_reload","_emu_cw_host_seen","_emu_zone_lookup_due","_emu_host_io","_emu_u2_busy_next","_emu_u2_freq_sent","_emu_u2_bal_sent","_emu_delayed_freq_run","_emu_zone_lookup_gave_way","_emu_zone_lookup_run","_emu_new_fix","_emu_override_fail","_emu_cuckoo_holds_lookup","_emu_ms_align","_emu_menu_export_start","_emu_menu_export_pending","_emu_menu_export_next","_malloc","_free"]'

CFLAGS=("${INCS[@]}" "${DEFS[@]}" -O2 -Wno-implicit-function-declaration)

# Optional firmware features (-DEMU_HAS_*), probed from the source. Shared with the native twin.
. ./fw_features.sh
. ./fw_bodies.sh
fw_bodies .
CFLAGS+=(${FW_FEATURES[@]+"${FW_FEATURES[@]}"})   # the guard: an empty array under set -u on bash 3.2

echo "[1/3] compile firmware + shim objects from source"
# astro.c only exists on the astro-pack/rollup branches; building against a leaner branch
# (e.g. the tempcomp PR branch) just skips it — main.c there makes no astro calls.
ASTRO_O=""
if [ -f "$FW/Core/Src/astro.c" ]; then
  emcc -c "$FW/Core/Src/astro.c"    -o astro.o      "${CFLAGS[@]}"
  ASTRO_O=astro.o
fi
emcc -c "$FW/Core/Src/zonedetect.c" -o zonedetect.o "${CFLAGS[@]}"
emcc -c emu_data.c                  -o emu_data.o   "${CFLAGS[@]}"
emcc -c hal_behav.c                 -o hal_behav.o  "${CFLAGS[@]}"

echo "[2/3] compile main_wrap.c -> main_redir.o"
emcc -c main_wrap.c -o main_redir.o "${CFLAGS[@]}"

echo "[3/3] link -> ../clock-fw.mjs"
# GROWABLE_ARRAYBUFFERS=0: emscripten 6.0.2's default (1) puts the growable heap on
# memory.toResizableBuffer(), yet still decodes any string over 16 bytes from a HEAPU8.subarray().
# Chromium's TextDecoder rejects a view onto a resizable buffer (node's accepts it), so every
# string-returning export threw in the browser: $PMSTAR, every simulated second. With 0 the heap is
# a plain buffer whose views emscripten rebuilds on growth. strings_check.mjs covers it.
emcc main_redir.o $ASTRO_O zonedetect.o stm32_shim.c emu_data.o hal_behav.o \
  "${INCS[@]}" "${DEFS[@]}" -O2 \
  --js-library stubs.js \
  -sERROR_ON_UNDEFINED_SYMBOLS=0 \
  -sEXPORTED_RUNTIME_METHODS='["ccall","cwrap","HEAPU8"]' \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=node,web \
  -sALLOW_MEMORY_GROWTH=1 -sGROWABLE_ARRAYBUFFERS=0 \
  -sSINGLE_FILE=1 \
  -o ../clock-fw.mjs

# The date board's image, as it is flashed: the app runs it in an emulated processor (js/date-board.js).
node -e 'const fs = require("fs"), image = fs.readFileSync(process.argv[1]).toString("base64");
  fs.writeFileSync(process.argv[2], `export default Uint8Array.from(atob("${image}"), (c) => c.charCodeAt(0));\n`);' \
  ../firmware/qspi/output/fwd.bin ../date-fw.mjs

echo "OK -> ../clock-fw.mjs, ../date-fw.mjs  ($(date +%H:%M:%S))"
