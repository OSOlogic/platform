(* osoST-dialect Structured Text from borrell-ladder 1.2.0 *)
(* Program: subprogramas *)
(* main llama a arranque_bombas (en automático) y a alarmas; init fija la consigna en el primer scan; parpadeo cada 500 ms *)
(* Host symbols are osodb tags via tag_read/tag_write (#30/#31); see osodb_bindings.cfg.
   Timers/counters use millis() (#12): the PLC clock, not the ladder scan dt. *)

TRAP millis() : DINT                   TRAP #12;
TRAP tag_read(id : DINT) : DINT        TRAP #30;
TRAP tag_write(id : DINT; value : DINT) TRAP #31;

VAR_GLOBAL
  _FirstScan : BOOL := TRUE;
  M_Inicializado : BOOL;
  T_Bomba2_Q : BOOL;
  T_Nivel_Q : BOOL;
  DI_Auto : BOOL;
  DO_Bomba1 : BOOL;
  DO_Bomba2 : BOOL;
  M_Alarma : BOOL;
  DO_Sirena : BOOL;
  M_PilotoAlarma : BOOL;
  M_Parpadeo : BOOL;
  DO_Piloto : BOOL;
  DI_Marcha : BOOL;
  DI_Paro : BOOL;
  M_NivelAlto : BOOL;
  DI_Termico : BOOL;
  M_Consigna : REAL;
  T_Bomba2_ET : REAL;
  T_Nivel_ET : REAL;
  AI_Nivel : REAL;
  _t0_T_Bomba2 : DINT := 0;
  _run_T_Bomba2 : BOOL := FALSE;
  _t0_T_Nivel : DINT := 0;
  _run_T_Nivel : BOOL := FALSE;
  _n1 : BOOL := FALSE;
  _n2 : BOOL := FALSE;
  _n3 : BOOL := FALSE;
  _n4 : BOOL := FALSE;
  _n5 : BOOL := FALSE;
  _n6 : BOOL := FALSE;
  _n7 : BOOL := FALSE;
  _n8 : BOOL := FALSE;
  _n9 : BOOL := FALSE;
  _n10 : BOOL := FALSE;
  _n11 : BOOL := FALSE;
  _n12 : BOOL := FALSE;
  _n13 : BOOL := FALSE;
  _n14 : BOOL := FALSE;
  _n15 : BOOL := FALSE;
  _n16 : BOOL := FALSE;
  _n17 : BOOL := FALSE;
  _n18 : BOOL := FALSE;
  _n19 : BOOL := FALSE;
  _n20 : BOOL := FALSE;
  _n21 : BOOL := FALSE;
  _tick_parpadeo : DINT := 0;
END_VAR

PROCEDURE sp_init()  (* Primer scan tras un arranque en frío *)
VAR acc : BOOL; END_VAR
  acc := TRUE;
  IF acc THEN M_Consigna := 80.0; END_IF;
  IF acc THEN M_Inicializado := TRUE; END_IF;
END_PROCEDURE

PROCEDURE sp_arranque_bombas()  (* Bomba 1 con enclavamiento; bomba 2 entra 5 s después *)
VAR acc : BOOL; END_VAR
  acc := DI_Marcha;
  _n10 := acc;
  acc := DO_Bomba1;
  _n10 := _n10 OR acc;
  acc := _n10;
  acc := acc AND NOT DI_Paro;
  DO_Bomba1 := acc;
  acc := DO_Bomba1;
  IF acc THEN
    IF NOT _run_T_Bomba2 THEN _t0_T_Bomba2 := millis(); _run_T_Bomba2 := TRUE; END_IF;
    T_Bomba2_ET := millis() - _t0_T_Bomba2;
    IF T_Bomba2_ET >= 5000.0 THEN T_Bomba2_ET := 5000.0; T_Bomba2_Q := TRUE; ELSE T_Bomba2_Q := FALSE; END_IF;
  ELSE _run_T_Bomba2 := FALSE; T_Bomba2_Q := FALSE; T_Bomba2_ET := 0.0; END_IF;
  acc := T_Bomba2_Q;
  DO_Bomba2 := acc;
END_PROCEDURE

PROCEDURE sp_alarmas()  (* Nivel alto mantenido 2 s o térmico *)
VAR acc : BOOL; END_VAR
  acc := NOT M_Inicializado;
  IF acc THEN RETURN; END_IF;
  acc := TRUE;
  acc := acc AND (AI_Nivel > M_Consigna);
  IF acc THEN
    IF NOT _run_T_Nivel THEN _t0_T_Nivel := millis(); _run_T_Nivel := TRUE; END_IF;
    T_Nivel_ET := millis() - _t0_T_Nivel;
    IF T_Nivel_ET >= 2000.0 THEN T_Nivel_ET := 2000.0; T_Nivel_Q := TRUE; ELSE T_Nivel_Q := FALSE; END_IF;
  ELSE _run_T_Nivel := FALSE; T_Nivel_Q := FALSE; T_Nivel_ET := 0.0; END_IF;
  acc := T_Nivel_Q;
  M_NivelAlto := acc;
  acc := M_NivelAlto;
  _n16 := acc;
  acc := DI_Termico;
  _n16 := _n16 OR acc;
  acc := _n16;
  M_Alarma := acc;
END_PROCEDURE

PROCEDURE sp_parpadeo()  (* Intermitencia de 1 Hz para pilotos *)
VAR acc : BOOL; END_VAR
  acc := NOT M_Parpadeo;
  M_Parpadeo := acc;
END_PROCEDURE

PROCEDURE main()
VAR acc : BOOL; END_VAR
  DI_Auto := (tag_read(0) <> 0);
  DI_Marcha := (tag_read(5) <> 0);
  DI_Paro := (tag_read(6) <> 0);
  AI_Nivel := TO_REAL(tag_read(7));
  DI_Termico := (tag_read(8) <> 0);
  IF _FirstScan THEN
    sp_init();
  END_IF;
  acc := DI_Auto;
  IF acc THEN sp_arranque_bombas(); END_IF;
  acc := NOT DI_Auto;
  IF acc THEN DO_Bomba1 := FALSE; END_IF;
  IF acc THEN DO_Bomba2 := FALSE; END_IF;
  acc := TRUE;
  IF acc THEN sp_alarmas(); END_IF;
  acc := M_Alarma;
  DO_Sirena := acc;
  acc := M_Alarma;
  M_PilotoAlarma := acc;
  acc := M_PilotoAlarma;
  acc := acc AND M_Parpadeo;
  DO_Piloto := acc;
  IF _FirstScan OR (millis() - _tick_parpadeo) >= 500 THEN
    sp_parpadeo(); _tick_parpadeo := millis();
  END_IF;
  tag_write(1, DO_Bomba1 ? 1 : 0);
  tag_write(2, DO_Bomba2 ? 1 : 0);
  tag_write(3, DO_Sirena ? 1 : 0);
  tag_write(4, DO_Piloto ? 1 : 0);
  _FirstScan := FALSE;
END_PROCEDURE

