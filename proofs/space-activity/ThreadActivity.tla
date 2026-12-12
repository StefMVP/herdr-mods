-------------------------- MODULE ThreadActivity ---------------------------
EXTENDS Naturals, TLC

CONSTANT GuardWait, GuardUnavailable, GuardReport
VARIABLES live, agent, shown, reported, screen, records, forks
vars == <<live, agent, shown, reported, screen, records, forks>>
Words == {"none", "idle", "done", "working", "blocked", "error"}
Screens == {"unknown", "working", "working-composer", "waiting", "waiting-composer", "blocked"}
Composer == {"working-composer", "waiting-composer"}
Waiting == {"waiting", "waiting-composer"}
Evidence == {shown, reported}

Init == /\ live \in BOOLEAN /\ agent \in BOOLEAN
        /\ shown \in Words /\ reported \in Words
        /\ screen \in Screens /\ records \in 0..2 /\ forks \in 0..2

Next == UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* threadActivity, with the recognized agent gate folded into agent.
Phase == IF GuardUnavailable /\ ~live THEN "unavailable"
         ELSE IF ~agent THEN "not-agent"
         ELSE IF "error" \in Evidence THEN "error"
         ELSE IF screen = "blocked" THEN "blocked"
         ELSE IF screen \in Composer THEN
           IF screen = "waiting-composer" /\ GuardWait THEN "waiting" ELSE
             IF screen = "working-composer" THEN "working" ELSE "idle"
         ELSE IF "blocked" \in Evidence THEN "blocked"
         ELSE IF screen = "waiting" /\ GuardWait THEN "waiting"
         ELSE IF screen = "working" \/ shown = "working" \/ (GuardReport /\ reported = "working") THEN "working"
         ELSE IF shown \in {"idle", "done"} THEN shown
         ELSE IF reported \in {"idle", "done"} THEN reported ELSE "unknown"

Working == Phase \in {"working", "waiting"}
ChildUnits == IF Phase \in {"unavailable", "not-agent"} THEN 0
              ELSE IF records >= forks THEN records ELSE forks
Units == ChildUnits + IF Working THEN 1 ELSE 0

UnavailableCountsZero == ~live => Phase = "unavailable" /\ Units = 0
NonAgentCountsZero == live /\ ~agent => Phase = "not-agent" /\ Units = 0
WaitIsWorking ==
  live /\ agent /\ screen \in Waiting /\ "error" \notin Evidence /\
  (screen \in Composer \/ "blocked" \notin Evidence)
  => Phase = "waiting" /\ Working /\ Units = ChildUnits + 1
ReportedWorkIsVisible ==
  live /\ agent /\ reported = "working" /\ "error" \notin Evidence /\
  "blocked" \notin Evidence /\ screen # "blocked"
  => Working
AttentionIsPreserved ==
  live /\ agent /\ ("error" \in Evidence \/ screen = "blocked" \/
  ("blocked" \in Evidence /\ screen \notin Composer))
  => Phase \in {"blocked", "error"} /\ Units = ChildUnits
ForksCountOnce ==
  live /\ agent => ChildUnits \in {records, forks} /\ ChildUnits >= records /\ ChildUnits >= forks
NoEvidenceIsUnknown ==
  live /\ agent /\ Evidence = {"none"} /\ screen = "unknown" => Phase = "unknown"
SeenCompletionStaysIdle ==
  live /\ agent /\ shown = "idle" /\ reported = "done" /\ screen = "unknown" => Phase = "idle"
=============================================================================
