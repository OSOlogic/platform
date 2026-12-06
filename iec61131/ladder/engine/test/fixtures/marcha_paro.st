(* IEC 61131-3 Structured Text exported by Borrell.Ladder 1.2.0 from borrell-ladder *)
(* Program: marcha_paro *)
(* Marcha/paro con enclavamiento, térmico y piloto de marcha con retardo *)
(* Notes:
   - Host symbols are VAR_GLOBAL of the CONFIGURATION: bind them to the I/O of the target (AT %I / %Q).
   - Numbers are LREAL; timer presets and ET are in ms (LREAL_TO_TIME / TIME_TO_LREAL: ms, check the target).
   - TON/TOF/TP/CTU/CTD are the standard function blocks; the ladder runtime measures the scan time, the PLC its own clock.
   - P/N contacts use explicit edge memories (_eN), as the ladder runtime (no edge on the first scan for N).
   - Retained marks, counters and timers (ladder 'retain') are in VAR_GLOBAL RETAIN.
   - A subprogram not called is not executed: its outputs keep their value and its timers freeze, as in the ladder.
   - Periodic subprograms are scheduled with a free running TON in the PROGRAM (alternative: a TASK with INTERVAL).
*)

PROGRAM marcha_paro
(* main: runs on every scan. Marcha/paro con enclavamiento, térmico y piloto de marcha con retardo *)
VAR_EXTERNAL
    DI_Marcha : BOOL; (* host DI.Marcha (input) *)
    DO_Motor : BOOL; (* host DO.Motor (output of the ladder) *)
    DI_Paro : BOOL; (* host DI.Paro (input) *)
    DI_Termico : BOOL; (* host DI.Termico (input) *)
    T_Arranque : TON; (* TON instance 'T_Arranque' *)
    DO_Piloto : BOOL; (* host DO.Piloto (output of the ladder) *)
END_VAR
VAR
    _FirstScan : BOOL := TRUE; (* first scan after a (re)start: the init subprograms *)
    _n1 : BOOL; (* node where branches join *)
END_VAR
    (* Rung 1: Motor: marcha con enclavamiento; paro y térmico NC *)
    _n1 := DI_Marcha;
    _n1 := _n1 OR DO_Motor;
    DO_Motor := _n1 AND NOT DI_Paro AND NOT DI_Termico;
    (* Rung 2: Piloto de marcha 3 s después de arrancar *)
    T_Arranque(IN := DO_Motor, PT := T#3000ms);
    DO_Piloto := T_Arranque.Q;
    _FirstScan := FALSE;
END_PROGRAM

CONFIGURATION Config
    VAR_GLOBAL
        T_Arranque : TON; (* TON instance 'T_Arranque' *)
        DI_Marcha : BOOL; (* host DI.Marcha (input) *)
        DO_Motor : BOOL; (* host DO.Motor (output of the ladder) *)
        DI_Paro : BOOL; (* host DI.Paro (input) *)
        DI_Termico : BOOL; (* host DI.Termico (input) *)
        DO_Piloto : BOOL; (* host DO.Piloto (output of the ladder) *)
    END_VAR
    RESOURCE Res1 ON PLC
        TASK MainTask(INTERVAL := T#100ms, PRIORITY := 1);
        PROGRAM MainInstance WITH MainTask : marcha_paro;
    END_RESOURCE
END_CONFIGURATION
