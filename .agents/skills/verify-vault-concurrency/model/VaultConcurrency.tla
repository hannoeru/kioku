---------------------------- MODULE VaultConcurrency ----------------------------
EXTENDS Naturals, TLC

Contents == {"c1", "c2", "c3"}
Ids == {"agentNote", "syncedNote", "writtenNote", "fileNote"}
Editors == {"edit", "restore"}
Procs == {"write", "upload", "put", "delete", "archive"} \cup Editors
Waiting == {"start", "hashing", "sha", "hash", "commitHash"}
Folder == {"plans/a", "plans/x", "plans/x-1"}

Gone == [live |-> FALSE, path |-> "none", origin |-> "none", status |-> "none", version |-> 0, content |-> "none"]
NoteAt(p, o, c) == [live |-> TRUE, path |-> p, origin |-> o, status |-> "active", version |-> 1, content |-> c]

VARIABLES notes, hist, coll, fileRow, fileSha, tomb,
          pc, writeContent, editBase, editContent, editPath,
          upContent, upRow, upTarget, upBase, delTarget, delHashes,
          leaked, lost, deletedHist

vault == <<notes, hist, coll, fileRow, fileSha, tomb>>
writeLocals == <<writeContent>>
editLocals == <<editBase, editContent, editPath>>
upLocals == <<upContent, upRow, upTarget, upBase>>
delLocals == <<delTarget, delHashes>>
locals == <<writeLocals, editLocals, upLocals, delLocals>>
ghosts == <<leaked, lost, deletedHist>>
vars == <<vault, pc, locals, ghosts>>

Live(i) == notes[i].live
Holders(p) == {i \in Ids : Live(i) /\ notes[i].path = p}
ReadOnly(p) == coll /\ p \in Folder
FreePath(p) ==
  IF Holders(p) = {} THEN p
  ELSE IF p = "plans/x" /\ Holders("plans/x-1") = {} THEN "plans/x-1"
  ELSE "none"
Go(p, s) == pc' = [pc EXCEPT ![p] = s]
Leak(i, c) == leaked' = (leaked \/ (c \in tomb /\ c # notes[i].content))
SetNote(i, c, p, s) ==
  /\ notes' = [notes EXCEPT ![i] = [@ EXCEPT !.content = c, !.path = p, !.status = s, !.version = @ + 1]]
  /\ hist' = [hist EXCEPT ![i] = @ \cup {c}]

Init ==
  /\ coll \in BOOLEAN
  /\ notes = [i \in Ids |->
       IF i = "agentNote" THEN NoteAt("fact/a", "agent", "c1")
       ELSE IF i = "syncedNote" /\ coll THEN NoteAt("plans/x", "collection", "c2")
       ELSE Gone]
  /\ hist = [i \in Ids |-> IF notes[i].live THEN {notes[i].content} ELSE {}]
  /\ fileRow = IF coll THEN "syncedNote" ELSE "none"
  /\ fileSha = IF coll THEN "c2" ELSE "none"
  /\ tomb = {}
  /\ pc = [p \in Procs |-> "start"]
  /\ writeContent = "none"
  /\ editBase = [e \in Editors |-> 0]
  /\ editContent = [e \in Editors |-> "keep"]
  /\ editPath = [e \in Editors |-> "keep"]
  /\ upContent = "none" /\ upRow = "none" /\ upTarget = "none" /\ upBase = 0
  /\ delTarget = "none" /\ delHashes = {}
  /\ leaked = FALSE /\ lost = FALSE /\ deletedHist = {}

WriteChecksPath ==
  /\ pc["write"] = "start"
  /\ IF ReadOnly("plans/x")
       THEN Go("write", "refused") /\ UNCHANGED writeContent
       ELSE \E c \in Contents : writeContent' = c /\ Go("write", "hashing")
  /\ UNCHANGED <<vault, editLocals, upLocals, delLocals, ghosts>>

WriteCommits ==
  /\ pc["write"] = "hashing"
  /\ LET p == FreePath("plans/x") IN
       IF writeContent \in tomb THEN Go("write", "tombstoned") /\ UNCHANGED <<vault, ghosts>>
       ELSE IF p = "none" THEN Go("write", "failed") /\ UNCHANGED <<vault, ghosts>>
       ELSE /\ notes' = [notes EXCEPT !["writtenNote"] = NoteAt(p, "agent", writeContent)]
            /\ hist' = [hist EXCEPT !["writtenNote"] = {writeContent}]
            /\ Leak("writtenNote", writeContent)
            /\ Go("write", "created")
            /\ UNCHANGED <<coll, fileRow, fileSha, tomb, lost, deletedHist>>
  /\ UNCHANGED locals

CommitEdit(e, base, c, p) ==
  LET cur == notes["agentNote"]
      content == IF c = "keep" THEN cur.content ELSE c
      path == IF p = "keep" THEN cur.path ELSE p
  IN
  IF ~cur.live THEN Go(e, "missing") /\ UNCHANGED <<vault, ghosts>>
  ELSE IF cur.version # base THEN Go(e, "conflict") /\ UNCHANGED <<vault, ghosts>>
  ELSE IF c # "keep" /\ c # cur.content /\ c \in tomb THEN Go(e, "tombstoned") /\ UNCHANGED <<vault, ghosts>>
  ELSE IF path # cur.path /\ Holders(path) # {} THEN Go(e, "failed") /\ UNCHANGED <<vault, ghosts>>
  ELSE /\ SetNote("agentNote", content, path, cur.status)
       /\ Leak("agentNote", content)
       /\ lost' = (lost \/ cur.version # base)
       /\ Go(e, "updated")
       /\ UNCHANGED <<coll, fileRow, fileSha, tomb, deletedHist>>

EditChoices(e) ==
  IF e = "edit" THEN Contents \X {"fact/a", "plans/a"}
  ELSE hist["agentNote"] \X {"fact/a"}

EditStarts(e) ==
  /\ pc[e] = "start"
  /\ LET n == notes["agentNote"] IN
       IF ~n.live THEN Go(e, "missing") /\ UNCHANGED <<vault, ghosts, editLocals>>
       ELSE IF ReadOnly(n.path) THEN Go(e, "refused") /\ UNCHANGED <<vault, ghosts, editLocals>>
       ELSE \E cp \in EditChoices(e) :
         LET c == IF cp[1] = n.content THEN "keep" ELSE cp[1]
             p == IF cp[2] = n.path THEN "keep" ELSE cp[2]
         IN
         IF p # "keep" /\ ReadOnly(p) THEN Go(e, "refused") /\ UNCHANGED <<vault, ghosts, editLocals>>
         ELSE IF c = "keep" /\ p = "keep" THEN Go(e, "unchanged") /\ UNCHANGED <<vault, ghosts, editLocals>>
         ELSE IF c = "keep" THEN CommitEdit(e, n.version, c, p) /\ UNCHANGED editLocals
         ELSE /\ editBase' = [editBase EXCEPT ![e] = n.version]
              /\ editContent' = [editContent EXCEPT ![e] = c]
              /\ editPath' = [editPath EXCEPT ![e] = p]
              /\ Go(e, "hashing")
              /\ UNCHANGED <<vault, ghosts>>
  /\ UNCHANGED <<writeLocals, upLocals, delLocals>>

EditCommits(e) ==
  /\ pc[e] = "hashing"
  /\ CommitEdit(e, editBase[e], editContent[e], editPath[e])
  /\ UNCHANGED locals

UploadStarts ==
  /\ pc["upload"] = "start"
  /\ IF ~coll
       THEN Go("upload", "null") /\ UNCHANGED upContent
       ELSE \E c \in Contents : upContent' = c /\ Go("upload", "sha")
  /\ UNCHANGED <<vault, ghosts, writeLocals, editLocals, delLocals, upRow, upTarget, upBase>>

UploadReadsRow ==
  /\ pc["upload"] = "sha"
  /\ IF fileRow # "none" /\ fileSha = upContent /\ Live(fileRow) /\ notes[fileRow].status = "active"
       THEN Go("upload", "unchanged") /\ UNCHANGED upRow
       ELSE upRow' = fileRow /\ Go("upload", "hash")
  /\ UNCHANGED <<vault, ghosts, writeLocals, editLocals, delLocals, upContent, upTarget, upBase>>

UploadCommit(t, base) ==
  LET cur == notes[t] IN
  IF ~coll THEN Go("upload", "refused") /\ UNCHANGED <<vault, ghosts>>
  ELSE IF cur.version # base THEN Go("upload", "refused") /\ UNCHANGED <<vault, ghosts>>
  ELSE /\ SetNote(t, upContent, cur.path, "active")
       /\ Leak(t, upContent)
       /\ fileRow' = t
       /\ fileSha' = upContent
       /\ Go("upload", "updated")
       /\ UNCHANGED <<coll, tomb, lost, deletedHist>>

UploadApplies ==
  /\ pc["upload"] = "hash"
  /\ LET byRow == IF upRow # "none" /\ Live(upRow) THEN {upRow} ELSE {}
         holders == Holders("plans/x")
         targets == IF byRow # {} THEN byRow ELSE holders
     IN
     IF holders # {} /\ holders # targets
       THEN Go("upload", "refused") /\ UNCHANGED <<vault, ghosts, upTarget, upBase>>
     ELSE IF targets = {} THEN
       IF upContent \in tomb \/ ~coll
         THEN Go("upload", "refused") /\ UNCHANGED <<vault, ghosts, upTarget, upBase>>
         ELSE /\ notes' = [notes EXCEPT !["fileNote"] = NoteAt("plans/x", "collection", upContent)]
              /\ hist' = [hist EXCEPT !["fileNote"] = {upContent}]
              /\ Leak("fileNote", upContent)
              /\ fileRow' = "fileNote"
              /\ fileSha' = upContent
              /\ Go("upload", "created")
              /\ UNCHANGED <<coll, tomb, lost, deletedHist, upTarget, upBase>>
     ELSE LET t == CHOOSE i \in targets : TRUE
              n == notes[t]
          IN
          IF upContent # n.content /\ upContent \in tomb
            THEN Go("upload", "refused") /\ UNCHANGED <<vault, ghosts, upTarget, upBase>>
          ELSE IF upContent = n.content /\ n.status = "active" /\ n.origin = "collection" THEN
            IF ~coll
              THEN Go("upload", "refused") /\ UNCHANGED <<vault, ghosts, upTarget, upBase>>
              ELSE /\ fileRow' = t
                   /\ fileSha' = upContent
                   /\ Go("upload", "unchanged")
                   /\ UNCHANGED <<notes, hist, coll, tomb, ghosts, upTarget, upBase>>
          ELSE IF upContent = n.content THEN UploadCommit(t, n.version) /\ UNCHANGED <<upTarget, upBase>>
          ELSE /\ upTarget' = t
               /\ upBase' = n.version
               /\ Go("upload", "commitHash")
               /\ UNCHANGED <<vault, ghosts>>
  /\ UNCHANGED <<writeLocals, editLocals, delLocals, upContent, upRow>>

UploadCommits ==
  /\ pc["upload"] = "commitHash"
  /\ UploadCommit(upTarget, upBase)
  /\ UNCHANGED locals

PutCollection ==
  /\ pc["put"] = "start"
  /\ IF coll THEN Go("put", "ok") /\ UNCHANGED coll
     ELSE IF \E i \in Ids : Live(i) /\ notes[i].path \in Folder /\ (notes[i].status = "active" \/ notes[i].origin # "collection")
       THEN Go("put", "conflict") /\ UNCHANGED coll
       ELSE coll' = TRUE /\ Go("put", "ok")
  /\ UNCHANGED <<notes, hist, fileRow, fileSha, tomb, locals, ghosts>>

DeleteStarts ==
  /\ pc["delete"] = "start"
  /\ \E t \in {"agentNote", "writtenNote"} :
       /\ delTarget' = t
       /\ delHashes' = IF Live(t) THEN hist[t] ELSE {}
  /\ Go("delete", "hashing")
  /\ UNCHANGED <<vault, ghosts, writeLocals, editLocals, upLocals>>

DeleteCommits ==
  /\ pc["delete"] = "hashing"
  /\ LET n == notes[delTarget] IN
       IF ~n.live THEN Go("delete", "not_found") /\ UNCHANGED <<vault, ghosts>>
       ELSE IF ReadOnly(n.path) THEN Go("delete", "refused") /\ UNCHANGED <<vault, ghosts>>
       ELSE /\ tomb' = tomb \cup delHashes \cup {n.content}
            /\ notes' = [notes EXCEPT ![delTarget] = Gone]
            /\ deletedHist' = deletedHist \cup hist[delTarget]
            /\ hist' = [hist EXCEPT ![delTarget] = {}]
            /\ Go("delete", "deleted")
            /\ UNCHANGED <<coll, fileRow, fileSha, leaked, lost>>
  /\ UNCHANGED locals

Archive ==
  /\ pc["archive"] = "start"
  /\ \E t \in {"agentNote", "writtenNote"} :
       IF ~Live(t) THEN Go("archive", "not_found") /\ UNCHANGED vault
       ELSE IF ReadOnly(notes[t].path) THEN Go("archive", "refused") /\ UNCHANGED vault
       ELSE IF notes[t].status = "archived" THEN Go("archive", "unchanged") /\ UNCHANGED vault
       ELSE /\ SetNote(t, notes[t].content, notes[t].path, "archived")
            /\ Go("archive", "archived")
            /\ UNCHANGED <<coll, fileRow, fileSha, tomb>>
  /\ UNCHANGED <<locals, ghosts>>

Finished ==
  /\ \A p \in Procs : pc[p] \notin Waiting
  /\ UNCHANGED vars

Next ==
  \/ WriteChecksPath \/ WriteCommits
  \/ \E e \in Editors : EditStarts(e) \/ EditCommits(e)
  \/ UploadStarts \/ UploadReadsRow \/ UploadApplies \/ UploadCommits
  \/ PutCollection
  \/ DeleteStarts \/ DeleteCommits
  \/ Archive
  \/ Finished

CollectionFolderHoldsOnlyCollectionNotes ==
  coll => \A i \in Ids : (Live(i) /\ notes[i].path \in Folder) => notes[i].origin = "collection"

TombstoneStopsContent == ~leaked

DeleteTombstonesEveryVersion == deletedHist \subseteq tomb

NoLostUpdate == ~lost
=============================================================================
