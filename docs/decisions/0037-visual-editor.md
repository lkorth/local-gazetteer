# 0037: A visual editor next to Markdown

Status: Accepted, 2027-01-01

## Situation

Forms and hints ([decision 0036](0036-references-and-hints.md)) help with the hard parts of Markdown, but an author still sees its signs for headings, bold words, lists and tables. People who don't know Markdown want to write formatted text. The page has to stay plain Markdown, because the history, the comparison of two versions, the merge of two edits and the files of an export all depend on it.

## Decision

### The visual editor by default, and Markdown one tap away

The visual editor opens by itself, because the people it's for don't know that they could choose it, and the first thing they'd see is a text full of signs. "Visual" and "Markdown" stand above the text. The browser remembers a choice of Markdown, and nothing else. The Markdown text box is also what people get without JavaScript, if the script doesn't load or fails, and for a text that the visual editor can't keep as it is.

The Markdown view has no buttons for links and references, because whoever chooses it knows how to write them, and the line above it says how ([decision 0036](0036-references-and-hints.md)).

Visual editing relies on `contenteditable`, which has a history of problems with phone keyboards. If one shows up on a common phone, the last line of `visual-switch.ts` is where the default is set.

### Nobody is interrupted while it loads

On a slow connection, the text box is there for some seconds before the visual editor is. What happens then depends on what the author does at that moment:

- Nobody is in the text box: the visual editor takes its place. It takes no focus and doesn't scroll. If someone is in a field below, the page scrolls by as much as the text grew or shrank, so that the field stays where they see it. Not every browser does that by itself.
- Someone put the cursor in the text box and hasn't changed anything: the cursor goes to the same place in the visual text, and a phone shows the toolbar as it does after a tap.
- Someone already changed the text: they stay in the text box, and a message says that the visual editor is ready. A switch in the middle of a word could lose what a phone keyboard hasn't written yet, and a text that turns into another one under someone's hands is a shock.

The two buttons stand above the explanation of Markdown, which only the text box shows. So they stay in one place when the view changes, and nobody presses a tool by mistake.

A message about the loading shows only after a second. Most people never chose the visual editor, so the messages say what happened to their text and what they can do, and don't expect them to know what Markdown is.

### The text box has the text

The visual editor writes Markdown into the hidden text box after each change and sends the `input` event of typing. Saving, preview, drafts, hints, review and the merge of two edits work from the text box and know nothing about the visual editor.

It also works the other way. The editor remembers what it wrote. Before every change, and whenever the page or the text box reports something, it compares that with the text box. If they differ, something else wrote there: a restored draft, a merge, or the browser, which fills in a field again after a reload. The editor then shows the new text, starts a new undo history and drops the change that it was about to make. It never writes an old text over a new one.

### Only a changed block is written anew

A block is a paragraph, a heading, a list, a quote or a table. `source-text.ts` in `packages/editor/src/visual` keeps the Markdown of every block that an author didn't change, and the space between two blocks that are still neighbors. So opening and saving changes nothing, and an undo of everything gives back the exact text.

Milkdown can keep the source too (`preserveSourceCtx`), and the editor takes the place of each block in the text from there. The joining is our own, for two reasons. Milkdown writes the whole document anew if one of its checks fails, without saying so, and it makes one blank line of several around a changed block.

The space between two blocks can hold link definitions, which show nowhere but which a link far away can need. Each one stays once and in its order, because the first definition of a name counts, and a blank line keeps it apart from a changed block.

A block that does change gets backslashes before signs that could be Markdown, and a table gets its columns lined up. Readers see no difference.

### Two checks, in the browser

- When a text opens, the editor writes every block anew and compares what the two texts say. If they differ, or if it can't tell where a block stands in the text, the page stays in Markdown, and the author reads why. Examples are a table without rows or with a row that is too long, and bold signs that overlap.
- After a pause in typing, and before the form goes away, the editor reads back what it wrote. A block that kept its Markdown can mean something else next to a new one: two lists become one, and a block of code without an end takes in what follows. The editor then writes the blocks around that place anew. If that doesn't help, it tells the author which part to check in the preview.

### What readers see is what shows

HTML and comments show as gray code, because readers never see them. A picture from another site shows as a line that says so. A web or mail address is a link as soon as its words make one, because readers see it as one. The function that finds addresses is the parser's own (`mdast-util-gfm-autolink-literal`), and the Markdown has the address as people type it, without a backslash. A link to a page inside a link to a website becomes its words, because readers would see its brackets.

Pasted HTML is read in a document of its own, where nothing runs or loads. Scripts, colors, pictures from other sites and the addresses of relative links go, and a message says so for pictures. Merged cells become single ones, and the styles of Google Docs and the lists of Word turn into bold words and lists. Plain text is read as Markdown. A copy from the visual editor carries the address of its site in `data-gazetteer-copy`, and only a copy with the address of this site keeps its relative links and its main headings. ProseMirror's own sign for a copy (`data-pm-slice`) doesn't tell, because every editor that's built on ProseMirror writes it.

A mark of a reference shows the number that readers will see. The reference itself is a block that doesn't show, because the list below the text shows it. A selection can hold such a block without a sign of it, so the editor puts it back if its mark is still there, or if nothing pointed to it. A mark that is pasted from another page goes, with a message, unless the same source is here too. Otherwise it would name a wrong source. A reference that comes along gets a free label if the page uses its label for another source, or for a mark that still waits for one.

### The forms are the ones that exist

References, page links and photos open the forms of the editor script, which passes them to the visual editor (`visual-text.ts` has the types). A tap on a link selects it, and a button next to it opens the form. The Tab key always leaves the text, also in a list or a table, so nobody gets stuck there. `Ctrl+]` and `Ctrl+[` move an item of a list in and out. Outside a list the browser keeps them, because `Cmd+[` goes back in some browsers.

A form is about the text that was there when it opened. If something else changed the text box since, the form changes nothing and the author reads why.

### All tools show, above what's visible of the text

The toolbar has an icon for every tool and never scrolls sideways, because nobody looks for a tool that they can't see. On a phone it shows only the icons, each at least 44 pixels wide and high, in two rows or in three on the smallest screens. With more room, the names stand next to the icons, so people learn what they mean. A screen reader always gets the name. In a table, the tools that can't run there make room for the ones of the table, and the toolbar keeps its height so that the text doesn't jump.

The keyboard of a phone covers a part of the page, and an iPhone also moves the page up behind the screen. A toolbar at `top: 0` is then out of sight. Only `visualViewport` knows what still shows, so `keep-in-view.ts` takes the place of the toolbar from there. ProseMirror's own scrolling knows nothing of the toolbar or of that shift, so `handleScrollToSelection` replaces it.

When the text gets the focus on a touch screen or a narrow one, the page scrolls until the toolbar is at the top and the line with the cursor shows between it and the keyboard. It does so again once the keyboard is open. It stops as soon as someone scrolls by hand, and a wide screen with a mouse never moves.

Very large text makes the icons larger, but at least five stay in a row. If a keyboard leaves less than about three lines below the toolbar, the toolbar no longer stays on the screen, because the text matters more. It's still above the text for whoever scrolls up.

### A script of its own

The editor script imports the visual editor from `/assets/`, unless the browser remembers a choice of Markdown. Its name is in `data-visual` on the form. If it doesn't load, or throws an error later, the text box comes back with all of the text and a message. The Content Security Policy stays as it is.

### Milkdown, with exact versions

Milkdown (MIT) is built on ProseMirror and reads Markdown with the parser that renders our pages. All of its packages have the same exact version in `packages/editor/package.json`. Everything that ends up in the script has the MIT license, and the script names its libraries in a comment at the top.

We leave out the plugins that change a document on their own, the ones for empty lines, which write `<br />`, and its footnotes, which have nodes of ours instead. `setup.ts` lists them. Milkdown also has a plugin that reads bold signs next to Chinese, Japanese and Korean words in a friendlier way. It stays off, because the site doesn't read them like that.

## Options we did not take

- TipTap with its Markdown extension. It uses another parser, has no footnotes, and promises nothing about unchanged text. It put a backslash into every wiki link of the demo.
- ProseMirror with `prosemirror-markdown`. It's smaller, but it has no tables and no footnotes, and we would write what Milkdown has.
- Lexical with `@lexical/mdast`. It's marked experimental, and its documentation says that round trips are close and not exact.
- OverType, which colors the Markdown in a text box. People would still see the signs.
- Milkdown's own text after each change, for the two reasons above.
- A formatter that runs at a save. It changes lines that nobody touched, and it breaks unfinished references ([decision 0036](0036-references-and-hints.md)).
- A form that opens at a tap on a link. Nobody could put the cursor next to a link then.

## Consequences

- A page with 40 KB of text opens in one to two seconds on a laptop, and in about three with the processor slowed to a quarter. A key then takes about 40 and 80 ms until the next frame, against 30 and 40 ms in the Markdown text box. This was measured with Chromium on the local site. After a pause, the editor reads only the blocks around a change, because reading such a text as a whole takes about half a second. The hints read all of it in both ways of writing.
- The visual editor is about 170 KB compressed, and everyone who opens an editor downloads it, unless they chose Markdown. The browser keeps it until a release changes it. Reading pages never load it. A test sets its budget.
- Each way of writing has its own undo, so a switch starts a new one.
- The description of a photo, the alignment of a table and a line across have no tool. People change them in Markdown.
- An instance that was set up before this needs the script in its asset build. Without it, the switch doesn't show. [Deploying](../deploying.md#after-a-deploy) has the steps.

The tests change `visualViewport` the way a keyboard does. Only a real phone shows when it reports the keyboard, and what the browser scrolls by itself at that moment. So after a change to `keep-in-view.ts`, try a tap early and far down in a long text on an iPhone and on an Android phone.

Nobody has tried the visual editor in Safari or Firefox on a desktop, with a screen reader, or with text copied from the real Google Docs and Word. The tests run in Chromium, with samples of that HTML and a simulated input method.

### Updating Milkdown

1. Read the changelog of Milkdown from our version on, and look for changes to `preserveSourceCtx`, `sourceParserCtx`, `SerializerState.createSegmenter` and the lists of plugins. The first three are newer than the rest of its interface, and its documentation doesn't describe them.
2. Set the same new version for every `@milkdown` package in `packages/editor/package.json`, and run `pnpm install`. Check the licenses of packages that are new in the lockfile. `mdast-util-gfm-autolink-literal` and `mdast-util-to-markdown` must stay at the version that the parser uses, or the script gets two copies of each.
3. Run the tests of `packages/editor` and `apps/example`. `visual-text.test.ts` has the odd texts and the random ones, and `visual-editor.test.ts` opens every demo page. A failure there means that authors would lose or change words, so never adjust an expected text to make one pass.
4. Look for a new plugin in the presets that changes a document on its own, and add it to `QUIET` in `setup.ts`.
5. Run `visual-editor.spec.ts`, and try typing, a list and a table on a phone.
