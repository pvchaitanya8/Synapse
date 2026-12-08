# Use the Synapse workspace

Follow this walkthrough with the synthetic Spectroscopy lab workspace from the [local setup guide](SETUP.md).

1. Sign in with the configured local identity and open the Dashboard. If App Lock is set up for your account, unlock your workspace first.
2. Open Databank and select **Sample observations**. Open **Reviewed bench note** from the Collection. The Collection record links to its Page, so you can reopen the Page from other workspace views.
3. Follow a Page reference into Canvas or open an incoming relation in the Knowledge Graph. Synapse checks whether you can open the target.
4. In Synix, open research access, grant eligible Collection sources, and select **Reference peak**. Ask for a follow-up Quest and inspect the cited source.
5. Open the proposal and edit its title or deadline. Approve the proposal you want to keep and dismiss the others.
6. Find the saved Quest in Quests and its deadline in Chrono. The Dashboard uses persisted actions associated with visible records in your active Vault.
7. Lock, reload, and unlock the application. Reopen the approved Quest to confirm it was saved.

## Schedule a time block with Synix

Open Synix research access and grant eligible Calendar context. Preview the date, ask for a time block, and open **Execution details** to inspect the retrieval receipt. Review and approve the individual proposal. If the result is uncertain, check the original receipt before retrying. Revoking Calendar access retires the answer from the current view. A block you already approved remains in Calendar. [Calendar workflow test](desktop/e2e/synixCalendarJourney.ts)

## Data and recovery

Source selection is explicit, and provider access depends on current grants and source eligibility. Ordinary App Lock and browser draft recovery are separate. Keep the draft key available, and check recovery requirements before clearing browser storage. Local model responses in this walkthrough are simulated. [Security model](SECURITY.md) · [Synix protocol](SYNIX_PROTOCOL.md)
