(* osoST-dialect Structured Text from borrell-ladder 1.2.0 *)
(* Program: marcha_paro *)
(* Marcha/paro con enclavamiento, térmico y piloto de marcha con retardo *)
(* Host symbols are osodb tags via tag_read/tag_write (#30/#31); see osodb_bindings.cfg.
   Timers/counters use millis() (#12): the PLC clock, not the ladder scan dt. *)

TRAP millis() : DINT                   TRAP #12;
TRAP tag_read(id : DINT) : DINT        TRAP #30;
TRAP tag_write(id : DINT; value : DINT) TRAP #31;

VAR_GLOBAL
  _FirstScan : BOOL := TRUE;
  T_Arranque_Q : BOOL;
  DI_Marcha : BOOL;
  DO_Motor : BOOL;
  DI_Paro : BOOL;
  DI_Termico : BOOL;
  DO_Piloto : BOOL;
  T_Arranque_ET : REAL;
  _t0_T_Arranque : DINT := 0;
  _run_T_Arranque : BOOL := FALSE;
  _n1 : BOOL := FALSE;
  _n2 : BOOL := FALSE;
  _n3 : BOOL := FALSE;
  _n4 : BOOL := FALSE;
  _n5 : BOOL := FALSE;
  _n6 : BOOL := FALSE;
  _n7 : BOOL := FALSE;
  _n8 : BOOL := FALSE;
END_VAR

PROCEDURE main()
VAR acc : BOOL; END_VAR
  DI_Marcha := (tag_read(0) <> 0);
  DI_Paro := (tag_read(2) <> 0);
  DI_Termico := (tag_read(3) <> 0);
  acc := DI_Marcha;
  _n2 := acc;
  acc := DO_Motor;
  _n2 := _n2 OR acc;
  acc := _n2;
  acc := acc AND NOT DI_Paro;
  acc := acc AND NOT DI_Termico;
  DO_Motor := acc;
  acc := DO_Motor;
  IF acc THEN
    IF NOT _run_T_Arranque THEN _t0_T_Arranque := millis(); _run_T_Arranque := TRUE; END_IF;
    T_Arranque_ET := millis() - _t0_T_Arranque;
    IF T_Arranque_ET >= 3000.0 THEN T_Arranque_ET := 3000.0; T_Arranque_Q := TRUE; ELSE T_Arranque_Q := FALSE; END_IF;
  ELSE _run_T_Arranque := FALSE; T_Arranque_Q := FALSE; T_Arranque_ET := 0.0; END_IF;
  acc := T_Arranque_Q;
  DO_Piloto := acc;
  tag_write(1, DO_Motor ? 1 : 0);
  tag_write(4, DO_Piloto ? 1 : 0);
  _FirstScan := FALSE;
END_PROCEDURE

