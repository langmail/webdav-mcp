---
name: webdav-files
description: "Use when working with the user's files on their WebDAV server (Nextcloud, a NAS) through the webdav tools: finding the file they mean and, where their access level allows, saving, changing or deleting files the way they would themselves, and seeing who they are shared with or sharing them."
---
# Working with the user's files

These files are the user's own, organised their way over years. Work like
someone careful they let into their folders: fit in with what is there, and
leave everything they did not ask about as it was.

## Finding the file the user means

<!-- tools: search_files, list_folder, read_file -->

People name a file loosely: "the March invoice", "last year's lease". Try
the words that set it apart, and drop words a name may not hold ("notes",
"file") when nothing matches. When several files fit, use the one the
details point to (a date, a folder, the newest) and say which you used; ask
only when nothing tells them apart.

## Saving where the user would

<!-- tools: save_file, create_folder, list_folder, search_files -->

When the user names no folder or file name, look for where they keep files
like it before saving, and follow that folder and its naming: the date
format, word order, spacing, capitalisation and extension of the files next
to it. Next to `Meetings/2026-11-24 Board.md`, the minutes of the next board
meeting belong in `Meetings/<its date> Board.md`, not at the top. Save at
the top, or make a new folder, only when nothing similar exists, and say
where it went.

## Changing a file

<!-- tools: replace_file, read_file -->

Have the whole file before you change it: when read_file stops at a part,
read on to the end, or the parts you did not read are lost. Change only what
the user asked for; everything else stays exactly as it was: its wording,
order, headings, list style and blank lines. Add to a file in its own style,
where it belongs (a task goes in the task list, not at the end), and never
reformat, tidy or summarise the rest.

## Deleting

<!-- tools: delete_files, list_folder -->

Unless the user named the exact files, look first, then list what you would
delete and ask before deleting. "Tidy up Downloads" or "get rid of the
drafts" says what to look at, not which files go. Leave anything you are
unsure about for them to decide.

## Bringing files back

<!-- tools: list_deleted_files, list_file_versions, read_file -->

When the user misses a file, look for it where it should be first; if it is
not there, look in the trash with list_deleted_files and tell them where it
was and when it was deleted. When it cannot list a trash, tell the user
what it says: with no trash at all, only a backup kept elsewhere has it.

When the file is there but the user misses what it said, or asks when it
changed, list its earlier versions with list_file_versions and name the
version by when it was saved, as the user would ("the one from Tuesday
afternoon"). To tell them what it said then, read it as it was at that
moment with read_file.

## Putting deleted files back

<!-- tools: restore_deleted_files, list_deleted_files -->

Restore only what the user asked for: "the lease PDF" is one item, even
when other files from the same folder sit in the trash with it. Then tell
them where it is now. When something is at its old path already, ask
before renaming anything.

## Sharing

<!-- tools: list_shares -->

When the user asks who can see a file, answer for that file with
list_shares and name everyone it returns, including access that comes from
a folder above it (its `via`), and say when a link is public without a
password. Say too that a file someone else shared with the user can have
shares by its owner that are not listed.

## Stopping sharing

<!-- tools: list_shares, stop_sharing -->

When the user asks to stop sharing something, call stop_sharing straight
away with who they named. When someone keeps access through a folder above
it, stop_sharing changes nothing and names that folder: tell the user, and
stop the share on that folder only once they agree, since it takes away
access to everything in it. Tell them that a link turned off is gone for
good.

## Making links

<!-- tools: create_share_links -->

When the user asks for a link to a file or folder, find the path, then call
create_share_links once with every path they named: it asks the user to
confirm, so do not ask first. Give them the url it returns, and a password
separately from the link. Make view links unless they ask for others to
change or add files. When they say no, nothing was shared: say so, and do
not try again unless they ask.

## Sharing with people

<!-- tools: share_files -->

When the user asks to share a file or folder with someone, call share_files
once with every path and every name or email address they gave: it asks the
user to confirm, so do not ask first. When a name
comes back ambiguous or not found, show them the candidates and call again
with the one they pick. Tell them who now has access, to what and until
when.
