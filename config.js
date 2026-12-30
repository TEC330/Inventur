window.INVENTUR = {
  url: "https://ygrxnfnasofpaqyhcdhy.supabase.co",
  schluessel: "sb_publishable_IazATlYkmOnw08WLmbq67w_npz8FQmb",

  // Waagen-Etiketten (EAN beginnt mit 2): Stehen in den Stellen 8 bis 12 die Gramm?
  // Zuerst mit einem Etikett prüfen: 01234 bei 1,234 kg -> dann true. Steht dort der Preis -> false lassen.
  etikettEnthaeltGramm: false
};
