# 0035: Two people who edit a page at once

Status: Accepted, 2027-01-01. It replaces what [decision 0008](0008-editing.md) says about a second publish from the same version, and about an edit that waits while its page changes.

## Situation

Two people can open the editor of a page at the same time. The first one publishes. The second one used to get the form back with their own text and a comparison, and had to copy the other person's changes by hand. Most of the time both changed something else, so the site can do this work. Someone who skipped it, or missed a line, took back what the first person wrote without knowing.

An edit that waits for review had the same problem. As soon as someone else published, nobody could approve it any more, whatever it changed.

## Decision

`mergePages` in core puts three versions of a page into one: the version that both started from, the published one and the author's. It's a pure function.

### What counts as a conflict

Losing or changing a word without telling anyone is the worst that can happen here, so a case that isn't clear is a question for the author.

- The text merges by lines. A change that only one person made is taken. If both changed the same lines, or lines with nothing unchanged between them, the author decides. An empty line that nobody touched is enough between two changes, so neighboring paragraphs merge.
- An added or removed block can often stand in several places with the same result, for example before or after an empty line. It counts as touching all of these places. Otherwise it would depend on the diff algorithm whether there is a conflict.
- The fields merge one by one. Tags, other place types and event categories are sets, so both can add and remove some. The parts of an address belong together, and so do the two numbers of a location. Mixing them would name a place that nobody meant.
- If one person changed the kind of page and the other one filled in a field that the new kind can't have, the kind is a question too. Another kind hides its fields without anyone emptying them, so if the author keeps the old kind, those fields still have their values.
- "Both" puts one version below the other. An empty line goes between them, except in a list with the same bullets, in a list of sources and between rows of a table with as many cells. Otherwise two tables would become one, and the second one would lose columns.

### References

Footnotes connect two places in the text, so lines aren't enough.

- If both added `[^3]` for different sources, the author's one gets the next free number, and the editor says so. The published one keeps its name.
- If one person changed or removed a source and the other one used it in new text, the author decides, because the new sentence may no longer fit its source.
- At the end, each reference in the result is compared with the version that its line came from. It has to be a reference there too and lead to the same words, and no source may hide behind another one with the same name. If one doesn't pass, whatever the reason, the whole text is one conflict. This finds cases that no other rule knows, such as the link `[^2](/elm-park)`, which becomes a reference as soon as the other text defines `[^2]`. With a conflict somewhere, the check looks at the text with all of one side and with all of the other.
- A choice can leave out the source of a reference, and a mix of choices can bring in two sources with one name. The check runs again after the choices, and the editor names these references.
- To read references takes the Markdown parser, which would make a review queue with many outdated edits slow. So the merge skips it if no source changed and the lines are simple enough to see that every reference stays. In doubt, it parses.

### What the author sees

- Nothing is published without a look, also if there's no conflict, because two changes in different places can still contradict each other. The author gets the form with the changes of both, who changed the page, a comparison of what they changed, and presses Publish once more.
- With a conflict, the form shows both versions of each part above the fields, as radio buttons: theirs, mine, or both. The fields keep the author's own text until every part has an answer. After that, the form has the result, and the author can still change it.
- It's one HTML form, and it works without JavaScript. The answers are fields of the form, so they survive a preview, a problem with a field, a sign-in and an outage. The server keeps nothing between two requests and works everything out again.
- The id of a conflict is a hash of its three texts. If a third edit arrives while the author decides, only the parts that changed are asked again.
- The draft in the browser becomes the draft of the new text. An older draft keeps the version that it started from, so its changes are added to the page in the same way.
- The same happens when someone opens their own edit that waits for review and the page has changed since.

### Edits that wait for review

- If the page changed after an edit was sent and both changes fit together, the queue shows what the edit changes on the page as it is now. A reviewer can approve that.
- The approval stores a new revision. Its author is the author of the edit, because all of its changes are theirs. Its parent is the current version, and its column `combines` names the edit. The edit itself stays as it was sent, and the history links both and says that a reviewer approved them together. It doesn't name the reviewer, as for other approvals. That's in the audit log.
- Everyone can read such an edit, so anyone can compare what was sent with what went live.
- The form names the current version and the SHA-256 of the result. If either one is different at the approval, nothing is approved, and the reviewer reads that the page changed again.
- The rules of an approval apply, and the database checks them in the same transaction: the role of the reviewer, the protection of the page, and that the edit still waits. The new revision is stored as one that waits and then approved, so there's no second way to publish. A trigger refuses a revision that names an edit by someone else, on another page, or that doesn't wait.
- The questions that the edit answers close, and the approval counts for the author like any other.
- If both changed the same part, a reviewer can't approve the edit and doesn't choose for the author. The queue says so. The author gets the choice when they open the editor.
- If the page has all changes of the edit already, there's nothing to approve, and the reviewer can only take it off the queue by rejecting it.
- If the author had the editor open during the approval, their edit is what the form started from. So only the newer changes of other people are added, also if the approval comes in the middle of the author's publish.

### Versions that can't be a starting point

- If a moderator hid the version that the author started from ([decision 0031](0031-hidden-versions.md)), a conflict would show its lines. The editor then does what it did before: it keeps the author's text, says that there's no comparison, and takes the current version as the start.
- In the queue, such an edit can only be rejected, as before.
- The form names the version it started from. Only a version of this page that was live counts. Anything else could be the rejected edit of someone else, whose text not everyone may read.

## Options we did not take

- Publishing at once if there's no conflict. It saves a press, but then nobody has read the page that goes live.
- Conflict markers in the text area, as in Git. They need an explanation, and someone would publish them.
- Merging by words. It solves more cases and makes sentences that nobody wrote.
- Treating a list in the text as a set of lines. Two people who add an item at the same place have to choose "both", which is one press.
- A library for a three-way merge. It would be a new dependency, and the fields and the references would still need code of their own.
- Storing the unfinished decision on the server. It would need a table, a limit and a cleanup, and the form holds everything already.
- Telling people that someone else has the page open, locks, and editing together in real time. They need a connection that stays open, and this works without them.

- Letting a reviewer choose between two versions. They would write a part of the page in the name of the author.
- Making the reviewer the author of the result. The history would credit someone who wrote nothing.
- Changing the edit that waits. Revisions are append-only, and nobody could see any more what was sent.
- A new status for the edit that was sent. As with replaced edits in decision 0008, the rows say it already: a later revision names the edit.

## Consequences

- A change of `mergePages` can change what people are asked, so the tests check its rules with many random texts.
- Two edits that add something at the end of a page are a conflict, because their order is a decision.
- Hiding an edit that went live this way also offers the version that has its changes, and the later ones ([decision 0031](0031-hidden-versions.md)). The form says which of its lines the page still has, as for any version that was live. Nobody rejects the edit then: it keeps its status, so if an admin shows it again, everyone can read it as before.
- A page that someone rewrote is mostly one conflict. The author then reads both versions, as before.
- The comparison of two long texts starts from the lines that both have exactly once, because a complete table of all lines would be too large. Only a long stretch without such a line counts as changed as a whole. The history uses the same comparison.
