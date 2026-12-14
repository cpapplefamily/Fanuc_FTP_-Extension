/PROG  NAV
/ATTR
OWNER		= MNEDITOR;
COMMENT		= "NAV TEST";
PROG_SIZE	= 450;
CREATE		= DATE 26-11-18  TIME 08:00:00;
MODIFIED	= DATE 26-11-18  TIME 08:00:00;
FILE_NAME	= ;
VERSION		= 0;
LINE_COUNT	= 12;
MEMORY_SIZE	= 820;
PROTECT		= READ_WRITE;
TCD:  STACK_SIZE	= 0,
      TASK_PRIORITY	= 50,
      TIME_SLICE	= 0,
      BUSY_LAMP_OFF	= 0,
      ABORT_REQUEST	= 0,
      PAUSE_REQUEST	= 0;
DEFAULT_GROUP	= 1,*,*,*,*;
CONTROL_CODE	= 00000000 00000000;
/APPL
AUTO_SINGULARITY_HEADER;
  ENABLE_SINGULARITY_AVOIDANCE   : TRUE;
/MN
   1:  ! Remark JMP LBL[99] CALL MISSING ;
   2:  --eg: Wrapped remark P[99]
    :  with JMP LBL[88] and CALL NOPE ;
   3:  LBL[01:Start] ;
   4:  DO[1:Clamp]=ON ;
   5:  R[10]=R[10]+1 ;
   6:J P[1] 50% FINE ;
   7:L P[2:Approach] 100mm/sec CNT100 ;
   8:  PR[1]=P[1] ;
   9:  MESSAGE["JMP LBL[9] CALL FAKE"] ;
  10:  IF R[10]=0,JMP LBL[1] ;
  11:  CALL SUB ;
  12:  CALL SR[1] ;
/POS
P[1]{
   GP1:
	UF : 0, UT : 1,		CONFIG : 'N U T, 0, 0, 0',
	X =  1000.000  mm,	Y =     0.000  mm,	Z =   500.000  mm,
	W =     0.000 deg,	P =    90.000 deg,	R =     0.000 deg
};
P[2:Approach]{
   GP1:
	UF : 0, UT : 1,
	J1=     0.000 deg,	J2=   -15.000 deg,	J3=    30.000 deg,
	J4=     0.000 deg,	J5=   -75.000 deg,	J6=     0.000 deg
};
/END
