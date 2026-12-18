+++
title = "How Project Hyenas found a missing reference in ksmbd"
date = 2026-12-17
description = "How Project Hyenas’s research workflow connected an unresolved lifetime requirement to CVE-2026-89788 in ksmbd, and what controlled dynamic testing confirmed."
slug = "hyenas-ksmbd-workflow"
author = "[Cen Zhang](https://cenzhang.github.io/), [HyungSeok Han](https://daramg.gift/), and [Taesoo Kim](https://taesoo.kim/)"
toc = true
artwork = "hyenas-handoff"
+++

A lock can protect a table without protecting a pointer obtained from it. In the vulnerable code in ksmbd, the Linux kernel’s SMB server, a request to connect to a file share inserted a new entry into the session table under a write lock, then released the lock and started building the reply. Meanwhile, a concurrent logoff could remove and free the entry before the request finished accessing it. Insertion and removal used the same lock, but the request lacked its own reference to the entry after unlocking, leading to a use-after-free. The public record for [CVE-2026-89788][cve] describes this lifetime issue.

The race sounds simple in hindsight. During the audit, two questions were still open. Did the caller hold a reference through another path? Would logoff wait for the caller to finish? We investigated both with **Project Hyenas**, our internal research code scanner and a prototype of [codename MDASH][hyenas-mdash], Microsoft Security’s multi-model agentic scanning system for finding and validating exploitable vulnerabilities. This case study focuses on the research workflow. For deeper analysis, see the [Project Hyenas paper][hyenas-paper]. At the table insertion, Project Hyenas’s annotations marked the table-lock requirement as enforced while leaving the entry’s lifetime unresolved. Following that open question took the audit from share creation into session teardown.

## A tree becomes visible before it is ready

SMB calls the connection between a session and a file share a *tree connection*. ksmbd gives each tree an ID and stores it in the session’s XArray, a kernel table indexed by that ID. A tree enters the table as `TREE_NEW`. Ordinary lookup accepts it only after the creator finishes setting its permissions and marks it `TREE_CONNECTED`. A successful lookup takes a reference before releasing the table lock. [Tree management source][tree-source]

Logoff has to clean up every attached tree, including one still being initialized. A new tree is therefore visible to teardown before it is available to ordinary requests. That matters because SMB3 lets multiple transport connections, or *channels*, share one session. One channel can log off and free the tree while another is still initializing it, because the creator holds no reference of its own.

{{< figure src="cross-channel-race.svg" link="cross-channel-race.svg" width="600" height="442" alt="Session logoff can release the table’s only reference while the creator still holds a pointer. With a creator reference, the allocation survives removal." caption="The lower panel shows the same removal after the fix. One reference remains until the creator finishes." >}}

## Project Hyenas follows the pointer across the return

Project Hyenas’s Code Enricher analyzing `smb2_tree_connect()`, the handler that builds the reply, requested an annotated copy of the helper that creates the tree. Because the helper had not yet been enriched, that request launched another Code Enricher to analyze it on demand. The annotations recorded what each operation required, which requirements the analysis marked as satisfied, and which ones needed evidence from elsewhere. Project Hyenas calls this *enrichment*. The two excerpts show the code and condensed comments from the audit. Each links to its original annotation records.

{{< hyenas-enriched src="ksmbd_tree_conn_connect.enriched.c" annotations="ksmbd_tree_conn_connect.annotations.json" location="mgmt/tree_connect.c · lines 77–100" title="ksmbd_tree_conn_connect()" role="helper" lines=",,,,,,77,,78,79,80,,,,,82,83,,84,85,,,,,100," >}}

At `xa_store()`, Project Hyenas marked the lock requirement **enforced**. Both insertion and removal take `tree_conns_lock` for writing. The same line carries a second annotation, **lifetime unresolved**. The helper sets the count to one, and the table owns that reference. To account for the caller’s next use, Project Hyenas had to follow the pointer back across the return.

{{< hyenas-enriched src="smb2_tree_connect.enriched.c" annotations="smb2_tree_connect.annotations.json" location="smb2pdu.c · lines 2015–2051" title="smb2_tree_connect()" role="caller" lines=",,,,2015,,2016,,,2017,,2018,2019,,2021,,2045,,2046,2047,,,,2049,2050,2051,,," >}}

Two adjacent lines show how the caller handles different requirements. At line 2016 it checks the status returned by the helper. An insertion failure therefore takes the error path. At line 2017 the success path reads `status.tree_conn->id` for the reply. The status check establishes that insertion succeeded. It says nothing about who owns the tree at the instant of the read. Project Hyenas attached the open lifetime question to that line and recorded the helper as its origin. [Request handler source][handler-source]

## Logoff waits on one channel

Project Hyenas’s general auditor and Linux locking specialist both flagged the ID read as a static candidate. Its static validator then assessed whether that candidate was feasible for an authenticated, non-guest SMB3 client with two bound channels to its own session. Two protections mattered to the lifetime question.

**Does the creating request already own a reference?** An ordinary request holds the tree it looked up through `work->tcon`. Tree creation skips that lookup and uses the pointer returned by the insertion helper. The request holds a reference to the parent session, whose table can stay alive while individual entries are removed.

**Does logoff wait for the creator?** The analysis followed teardown into `ksmbd_conn_wait_idle()`. The wait covers work on the connection that issued logoff. The tree table belongs to the whole session. A creator already running on another bound channel falls outside that wait. [Logoff source][logoff-source] · [Connection-idle wait][idle-source]

With both questions answered, the static validator marked the finding **likely**. It predicted that the worker building the reply could read a tree another worker had already freed.

## KASAN records a four-byte read

Dynamic testing confirmed that prediction under controlled conditions. The kernel address sanitizer (KASAN) detected a slab use-after-free in `smb2_tree_connect()`, which also reproduced in a clean replay. In the separate test run summarized here, task 11 allocated the object, task 34 freed it, and task 11 then read four bytes at the start of the freed region. That access width and offset are consistent with the tree-ID read flagged during static analysis. Later writes are visible in the source, but the reported fault was a read.

{{< figure src="controlled-reproduction.svg" link="controlled-reproduction.svg" width="600" height="236" alt="Task 11 read bytes zero through three of a freed 64-byte slab region after task 34 released it." caption="The outlined four bytes show the access KASAN reported within the 64-byte slab region." >}}

Clean replay ran in a freshly booted QEMU guest. Starting from a fresh guest checked whether the result depended on state left behind during test development. The harness used privileged scheduling controls, so the evidence establishes the fault under the tested ordering. Its frequency in ordinary traffic remains unknown.

## The patch gives the creator a reference

The patch takes a second reference as soon as insertion succeeds, while the helper still holds the table lock. At unlock, the table owns one reference and the creator owns the other. If the helper waited until after unlocking, teardown could free the object before the increment. Xiang Mei reported the issue and Cen Zhang authored the fix. [Mainline patch][upstream-fix] · [Stable backport][stable-fix]

The creator can now hold a **live, detached tree**. It can safely inspect the object even after logoff has removed it from the session. Whether it may finish connecting the tree is a separate decision.

| Outcome | How the patch handles it |
| --- | --- |
| The tree is still attached | The handler marks it connected under the lock and drops its creator reference on exit. The table keeps its reference. |
| Logoff has detached the tree | The handler sees `TREE_DISCONNECTED` under the lock, fails the connect, and drops its creator reference. |
| Building the reply fails after insertion | Cleanup checks that the slot still holds this tree. Only the path that removes the entry drops the table reference. The handler releases its own reference on exit. |

Two details in the diff explain how that accounting survives an error. A tree ID can be reused, so cleanup compares the pointer in the slot with the object it intends to remove while holding the lock. The handler saves its creator-owned pointer in a local variable, so it can still release its reference on exit even if error handling clears `status.tree_conn`. [Patch diff][upstream-fix]

When reviewing a helper that returns a pointer from a shared table, start at the caller’s first use after unlock. Identify the reference that keeps the object alive through its last use. Then consider what the caller may still do if teardown removes the entry in between. In ksmbd the first question governs the read of the tree ID. The second governs the final transition to `TREE_CONNECTED`.

{{< note >}}
**About codename MDASH.** Project Hyenas is an internal research prototype behind [codename MDASH](https://www.microsoft.com/en-us/security/blog/2026/05/12/defense-at-ai-speed-microsofts-new-multi-model-agentic-security-system-tops-leading-industry-benchmark/), Microsoft Security’s multi-model agentic scanning system. Codename MDASH coordinates more than 100 specialized AI agents across multiple models to discover, validate, and help fix vulnerabilities from start to finish. It is now in preview as an agentic code scanner in Microsoft Defender. Learn more about [codename MDASH](https://www.microsoft.com/en-us/security/blog/2026/05/12/defense-at-ai-speed-microsofts-new-multi-model-agentic-security-system-tops-leading-industry-benchmark/) and [sign up to join the preview](https://aka.ms/AI-drivenScanningHarness).
{{< /note >}}

[cve]: https://www.cve.org/CVERecord?id=CVE-2026-89788
[hyenas-paper]: https://arxiv.org/abs/2612.04546
[hyenas-mdash]: https://www.microsoft.com/en-us/security/blog/2026/05/12/defense-at-ai-speed-microsofts-new-multi-model-agentic-security-system-tops-leading-industry-benchmark/
[tree-source]: https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/smb/server/mgmt/tree_connect.c?id=6916d5703ddf9a38f1f6c2cc793381a24ee914c6#n77
[handler-source]: https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/smb/server/smb2pdu.c?id=6916d5703ddf9a38f1f6c2cc793381a24ee914c6#n2015
[logoff-source]: https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/smb/server/smb2pdu.c?id=6916d5703ddf9a38f1f6c2cc793381a24ee914c6#n2244
[idle-source]: https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/smb/server/connection.c?id=6916d5703ddf9a38f1f6c2cc793381a24ee914c6#n316
[upstream-fix]: https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/commit/?id=b5ec6c462aab1062cf5d1e667ba7c6442f737055
[stable-fix]: https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/commit/?id=4e30fbd26e84efa2e5cbec4eb11e126ac0c79313
