-------------------------- MODULE ThreadActivity ---------------------------
EXTENDS Naturals, TLC

CONSTANT GuardWait, GuardUnavailable, GuardReport, GuardAuthScreen
VARIABLES live, agent, shown, reported, confirmBlocked, screen, records, forks
vars == <<live, agent, shown, reported, confirmBlocked, screen, records, forks>>
Words == {"none", "idle", "done", "working", "blocked", "error"}
Screens == {"unknown", "working", "working-composer", "waiting", "waiting-composer", "blocked"}
Composer == {"working-composer", "waiting-composer"}
Waiting == {"waiting", "waiting-composer"}
Evidence == {shown, reported}

Init == /\ live \in BOOLEAN /\ agent \in BOOLEAN
        /\ shown \in Words /\ reported \in Words
        /\ confirmBlocked \in BOOLEAN
        /\ screen \in Screens /\ records \in 0..2 /\ forks \in 0..2

Next == UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Status after stripping unconfirmed shown=blocked (mirrors shared/activity.js line 129).
StatusWord == IF shown = "blocked" THEN reported ELSE IF shown # "none" THEN shown ELSE reported

\* threadActivity, with the recognized agent gate folded into agent and needsScreenConfirmation
\* (including Antigravity transient startup kind="auth") modeled as confirmBlocked.
Phase == IF GuardUnavailable /\ ~live THEN "unavailable"
         ELSE IF ~agent THEN "not-agent"
         ELSE IF "error" \in Evidence THEN "error"
         ELSE IF screen = "blocked" THEN "blocked"
         ELSE IF screen \in Composer THEN
           IF screen = "waiting-composer" /\ GuardWait THEN "waiting" ELSE
             IF screen = "working-composer" THEN "working" ELSE "idle"
         ELSE IF "blocked" \in Evidence /\ (~GuardAuthScreen \/ ~confirmBlocked) THEN "blocked"
         ELSE IF screen = "waiting" /\ GuardWait THEN "waiting"
         ELSE IF screen = "working" \/ shown = "working" \/ (GuardReport /\ reported = "working") THEN "working"
         ELSE IF StatusWord = "done" THEN "done"
         ELSE IF StatusWord = "idle" \/ "blocked" \in Evidence THEN "idle" ELSE "unknown"

Working == Phase \in {"working", "waiting"}
ChildUnits == IF Phase \in {"unavailable", "not-agent"} THEN 0
              ELSE IF records >= forks THEN records ELSE forks
Units == ChildUnits + IF Working THEN 1 ELSE 0

UnavailableCountsZero == ~live => Phase = "unavailable" /\ Units = 0
NonAgentCountsZero == live /\ ~agent => Phase = "not-agent" /\ Units = 0
WaitIsWorking ==
  live /\ agent /\ screen \in Waiting /\ "error" \notin Evidence /\
  (screen \in Composer \/ "blocked" \notin Evidence \/ (GuardAuthScreen /\ confirmBlocked))
  => Phase = "waiting" /\ Working /\ Units = ChildUnits + 1
ReportedWorkIsVisible ==
  live /\ agent /\ reported = "working" /\ "error" \notin Evidence /\
  "blocked" \notin Evidence /\ screen # "blocked"
  => Working
AttentionIsPreserved ==
  live /\ agent /\ ("error" \in Evidence \/ screen = "blocked" \/
  ("blocked" \in Evidence /\ ~confirmBlocked /\ screen \notin Composer))
  => Phase \in {"blocked", "error"} /\ Units = ChildUnits
UnconfirmedBlockRequiresScreen ==
  live /\ agent /\ "error" \notin Evidence /\ screen # "blocked" /\
  "blocked" \in Evidence /\ confirmBlocked
  => Phase # "blocked"
ForksCountOnce ==
  live /\ agent => ChildUnits \in {records, forks} /\ ChildUnits >= records /\ ChildUnits >= forks
NoEvidenceIsUnknown ==
  live /\ agent /\ Evidence = {"none"} /\ screen = "unknown" => Phase = "unknown"
SeenCompletionStaysIdle ==
  live /\ agent /\ shown = "idle" /\ reported = "done" /\ screen = "unknown" => Phase = "idle"
=============================================================================
