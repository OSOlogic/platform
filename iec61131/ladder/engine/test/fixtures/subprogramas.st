(* IEC 61131-3 Structured Text exported by Borrell.Ladder 1.2.0 from borrell-ladder *)
(* Program: subprogramas *)
(* main llama a arranque_bombas (en automático) y a alarmas; init fija la consigna en el primer scan; parpadeo cada 500 ms *)
(* Notes:
   - Host symbols are VAR_GLOBAL of the CONFIGURATION: bind them to the I/O of the target (AT %I / %Q).
   - Numbers are LREAL; timer presets and ET are in ms (LREAL_TO_TIME / TIME_TO_LREAL: ms, check the target).
   - TON/TOF/TP/CTU/CTD are the standard function blocks; the ladder runtime measures the scan time, the PLC its own clock.
   - P/N contacts use explicit edge memories (_eN), as the ladder runtime (no edge on the first scan for N).
   - Retained marks, counters and timers (ladder 'retain') are in VAR_GLOBAL RETAIN.
   - A subprogram not called is not executed: its outputs keep their value and its timers freeze, as in the ladder.
   - Periodic subprograms are scheduled with a free running TON in the PROGRAM (alternative: a TASK with INTERVAL).
*)

FUNCTION_BLOCK SP_init
(* Subprogram 'init' (init, first scan): Primer scan tras un arranque en frío *)
VAR_EXTERNAL
    M_Consigna : LREAL; (* mark M.Consigna *)
    M_Inicializado : BOOL; (* mark M.Inicializado *)
END_VAR
    (* Rung 1: Consigna de nivel por defecto *)
    M_Consigna := 80.0;
    M_Inicializado := TRUE;
END_FUNCTION_BLOCK

FUNCTION_BLOCK SP_arranque_bombas
(* Subprogram 'arranque_bombas' (called with CALL): Bomba 1 con enclavamiento; bomba 2 entra 5 s después *)
VAR_EXTERNAL
    DI_Marcha : BOOL; (* host DI.Marcha (input) *)
    DO_Bomba1 : BOOL; (* host DO.Bomba1 (output of the ladder) *)
    DI_Paro : BOOL; (* host DI.Paro (input) *)
    T_Bomba2 : TON; (* TON instance 'T_Bomba2' *)
    DO_Bomba2 : BOOL; (* host DO.Bomba2 (output of the ladder) *)
END_VAR
VAR
    _n1 : BOOL; (* node where branches join *)
END_VAR
    (* Rung 1 *)
    _n1 := DI_Marcha;
    _n1 := _n1 OR DO_Bomba1;
    DO_Bomba1 := _n1 AND NOT DI_Paro;
    (* Rung 2 *)
    T_Bomba2(IN := DO_Bomba1, PT := T#5000ms);
    DO_Bomba2 := T_Bomba2.Q;
END_FUNCTION_BLOCK

FUNCTION_BLOCK SP_alarmas
(* Subprogram 'alarmas' (called with CALL): Nivel alto mantenido 2 s o térmico *)
VAR_EXTERNAL
    M_Inicializado : BOOL; (* mark M.Inicializado *)
    AI_Nivel : LREAL; (* host AI.Nivel (input) *)
    M_Consigna : LREAL; (* mark M.Consigna *)
    T_Nivel : TON; (* TON instance 'T_Nivel' *)
    M_NivelAlto : BOOL; (* mark M.NivelAlto *)
    DI_Termico : BOOL; (* host DI.Termico (input) *)
    M_Alarma : BOOL; (* mark M.Alarma *)
END_VAR
VAR
    _n1 : BOOL; (* node where branches join *)
END_VAR
    (* Rung 1: Sin consigna todavía no hay alarmas *)
    IF NOT M_Inicializado THEN RETURN; END_IF;
    (* Rung 2 *)
    T_Nivel(IN := (AI_Nivel > M_Consigna), PT := T#2000ms);
    M_NivelAlto := T_Nivel.Q;
    (* Rung 3 *)
    _n1 := M_NivelAlto;
    _n1 := _n1 OR DI_Termico;
    M_Alarma := _n1;
END_FUNCTION_BLOCK

FUNCTION_BLOCK SP_parpadeo
(* Subprogram 'parpadeo' (periodic, every 500 ms): Intermitencia de 1 Hz para pilotos *)
VAR_EXTERNAL
    M_Parpadeo : BOOL; (* mark M.Parpadeo *)
END_VAR
    (* Rung 1 *)
    M_Parpadeo := NOT M_Parpadeo;
END_FUNCTION_BLOCK

PROGRAM subprogramas
(* main: runs on every scan. main llama a arranque_bombas (en automático) y a alarmas; init fija la consigna en el primer scan; parpadeo cada 500 ms *)
VAR_EXTERNAL
    init : SP_init; (* subprogram 'init' (init, first scan) *)
    DI_Auto : BOOL; (* host DI.Auto (input) *)
    arranque_bombas : SP_arranque_bombas; (* subprogram 'arranque_bombas' (called with CALL) *)
    DO_Bomba1 : BOOL; (* host DO.Bomba1 (output of the ladder) *)
    DO_Bomba2 : BOOL; (* host DO.Bomba2 (output of the ladder) *)
    alarmas : SP_alarmas; (* subprogram 'alarmas' (called with CALL) *)
    M_Alarma : BOOL; (* mark M.Alarma *)
    DO_Sirena : BOOL; (* host DO.Sirena (output of the ladder) *)
    M_PilotoAlarma : BOOL; (* mark M.PilotoAlarma *)
    M_Parpadeo : BOOL; (* mark M.Parpadeo *)
    DO_Piloto : BOOL; (* host DO.Piloto (output of the ladder) *)
    parpadeo : SP_parpadeo; (* subprogram 'parpadeo' (periodic, every 500 ms) *)
END_VAR
VAR
    _FirstScan : BOOL := TRUE; (* first scan after a (re)start: the init subprograms *)
    tick_parpadeo : TON; (* schedule of 'parpadeo', every 500 ms *)
    _pwr : BOOL; (* power of the rung being evaluated *)
END_VAR
    (* init subprograms: first scan after a cold start, before main *)
    IF _FirstScan THEN
        init();
    END_IF;
    (* ===== Bombas ===== *)
    (* Rung 1: En automático se ejecuta arranque_bombas; fuera de automático sus salidas conservan el valor *)
    IF DI_Auto THEN arranque_bombas(); END_IF;
    (* Rung 2: Fuera de automático se paran las dos bombas *)
    _pwr := NOT DI_Auto;
    IF _pwr THEN DO_Bomba1 := FALSE; END_IF;
    IF _pwr THEN DO_Bomba2 := FALSE; END_IF;
    (* ===== Alarmas ===== *)
    (* Rung 3: Las alarmas se evalúan en cada scan *)
    alarmas();
    (* Rung 4: Sirena y piloto intermitente de alarma *)
    DO_Sirena := M_Alarma;
    M_PilotoAlarma := M_Alarma;
    (* Rung 5 *)
    DO_Piloto := M_PilotoAlarma AND M_Parpadeo;
    (* periodic subprograms, after main *)
    tick_parpadeo(IN := NOT tick_parpadeo.Q, PT := T#500ms);
    IF _FirstScan OR tick_parpadeo.Q THEN
        parpadeo();
    END_IF;
    _FirstScan := FALSE;
END_PROGRAM

CONFIGURATION Config
    VAR_GLOBAL
        T_Bomba2 : TON; (* TON instance 'T_Bomba2' *)
        T_Nivel : TON; (* TON instance 'T_Nivel' *)
        init : SP_init; (* subprogram 'init' (init, first scan) *)
        arranque_bombas : SP_arranque_bombas; (* subprogram 'arranque_bombas' (called with CALL) *)
        alarmas : SP_alarmas; (* subprogram 'alarmas' (called with CALL) *)
        parpadeo : SP_parpadeo; (* subprogram 'parpadeo' (periodic, every 500 ms) *)
        M_Consigna : LREAL; (* mark M.Consigna *)
        DI_Auto : BOOL; (* host DI.Auto (input) *)
        DO_Bomba1 : BOOL; (* host DO.Bomba1 (output of the ladder) *)
        DO_Bomba2 : BOOL; (* host DO.Bomba2 (output of the ladder) *)
        M_Alarma : BOOL; (* mark M.Alarma *)
        DO_Sirena : BOOL; (* host DO.Sirena (output of the ladder) *)
        M_PilotoAlarma : BOOL; (* mark M.PilotoAlarma *)
        M_Parpadeo : BOOL; (* mark M.Parpadeo *)
        DO_Piloto : BOOL; (* host DO.Piloto (output of the ladder) *)
        DI_Marcha : BOOL; (* host DI.Marcha (input) *)
        DI_Paro : BOOL; (* host DI.Paro (input) *)
        AI_Nivel : LREAL; (* host AI.Nivel (input) *)
        M_NivelAlto : BOOL; (* mark M.NivelAlto *)
        DI_Termico : BOOL; (* host DI.Termico (input) *)
    END_VAR
    VAR_GLOBAL RETAIN
        M_Inicializado : BOOL; (* mark M.Inicializado *)
    END_VAR
    RESOURCE Res1 ON PLC
        TASK MainTask(INTERVAL := T#100ms, PRIORITY := 1);
        PROGRAM MainInstance WITH MainTask : subprogramas;
    END_RESOURCE
END_CONFIGURATION
