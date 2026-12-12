--------------------------- MODULE SpaceActivity ---------------------------
EXTENDS Naturals, TLC

CONSTANTS MaxTime, MaxRevision, GuardAge, GuardRevision
VARIABLES now, revision, live, sample, request, published
vars == <<now, revision, live, sample, request, published>>
Empty == [at |-> 0, rev |-> 0, kind |-> "none"]
Kinds == {"working", "working-composer", "waiting", "waiting-composer", "blocked", "forks"}
Fresh(s) == now >= s.at /\ now - s.at < 2

Init ==
  /\ now = 0 /\ revision = 0 /\ live = TRUE
  /\ sample = Empty /\ request = Empty /\ published = Empty

Tick == /\ now < MaxTime /\ now' = now + 1
        /\ UNCHANGED <<revision, live, sample, request, published>>

ChangeTerminal ==
  /\ revision < MaxRevision /\ revision' = revision + 1
  /\ live' \in BOOLEAN
  /\ UNCHANGED <<now, sample, request, published>>

Poll ==
  /\ sample' = IF live /\ sample.rev = revision /\ Fresh(sample) THEN sample ELSE Empty
  /\ request' = IF live /\ request = Empty
                THEN [at |-> now, rev |-> revision, kind |-> "pending"] ELSE request
  /\ UNCHANGED <<now, revision, live, published>>

ReadEvidence ==
  /\ request.kind = "pending"
  /\ \E k \in Kinds: sample' = IF Fresh(request) THEN [request EXCEPT !.kind = k] ELSE sample
  /\ request' = Empty
  /\ UNCHANGED <<now, revision, live, published>>

ReadEmpty ==
  /\ request.kind = "pending"
  /\ sample' = IF Fresh(request) THEN Empty ELSE sample
  /\ request' = Empty
  /\ UNCHANGED <<now, revision, live, published>>

ReadFailed == /\ request.kind = "pending" /\ request' = Empty
              /\ UNCHANGED <<now, revision, live, sample, published>>


Publish == /\ published' = IF live /\ sample.rev = revision /\ Fresh(sample) THEN sample ELSE Empty
           /\ UNCHANGED <<now, revision, live, sample, request>>

Reset == /\ sample' = Empty /\ request' = Empty /\ published' = Empty
         /\ UNCHANGED <<now, revision, live>>

Next == Tick \/ ChangeTerminal \/ Poll \/ ReadEvidence \/ ReadEmpty \/ ReadFailed \/ Publish \/ Reset
Spec == Init /\ [][Next]_vars

Visible(s) ==
  /\ live /\ s.kind \in Kinds
  /\ (~GuardRevision \/ s.rev = revision)
  /\ (~GuardAge \/ Fresh(s))

VisibleIsFresh == \A s \in {sample, published}: Visible(s) => Fresh(s)
VisibleIsCurrent == \A s \in {sample, published}: Visible(s) => s.rev = revision
VisibleIsLive == \A s \in {sample, published}: Visible(s) => live
=============================================================================
