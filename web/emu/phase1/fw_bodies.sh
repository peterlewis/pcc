# fw_bodies.sh: writes fw_bodies.h, three pieces of the firmware that the emulator cannot link as they are. They are
# taken out of the source at every build, word for word, so they cannot fall behind it.
#   fw_main_pass()  one pass of the main loop (main.c, between the marks around `while (1)`)
#   fw_display()    the last part of it, from the coin cell on: what the modes need, and their pages
#   fw_pendsv()     the body of PendSV_Handler (stm32l4xx_it.c)
#   fw_usart2()     the body of USART2_IRQHandler: a byte from the date board
# Sourced by build.sh and conform/build_native.sh, after FW is set. The argument is the folder for the file.
fw_bodies(){
  local out="$1/fw_bodies.h" it="$FW/Core/Src/stm32l4xx_it.c"
  main_loop(){ tr -d '\r' < "$FW/Core/Src/main.c" | awk '/USER CODE BEGIN WHILE/{on=1;next} /USER CODE END WHILE/{on=0} on'; }
  body(){ tr -d '\r' < "$it" | awk -v name="$1" '$0 ~ "^void "name"\\(void\\)" {on=1; next} on && /^}/ {on=0} on && !/^{/ {print}'; }
  {
    echo "/* Written by fw_bodies.sh from the firmware's source. */"
    echo "static void fw_main_pass(void){"
    main_loop | sed -e '1,2{' -e 's/^ *while (1)//' -e 's/^ *{//' -e '}'
    echo "}"
    echo "static void fw_display(void){"; main_loop | awk '/if \(displayMode == MODE_VBAT\)/{on=1} on'; echo "}"
    echo "static void fw_pendsv(void){"; body PendSV_Handler; echo "}"
    echo "static void fw_usart2(void){"; body USART2_IRQHandler; echo "}"
  } > "$out"
  local n; n=$(wc -l < "$out")
  [ "$n" -gt 120 ] || { echo "ERROR: fw_bodies.h has only $n lines: the marks in the firmware's source have changed" >&2; return 1; }
}
