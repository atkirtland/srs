    // The card browser's editor pane: a card's preview, details, statistics, history and
    // settings. `stats()` returns the browser's current {report,audit}, which load in the
    // background; the returned function redraws the statistics once they arrive.
    function showCardEditor(editor,card,{title,reviewable,stats,browseNote,close}) {
      editor.empty();
      editor.createEl("h4",{text:title});
      editor.createEl("p",{text:card.group||"",cls:"srs-muted"});
      const skipped=templatesSkippedByFilter(card,config,configuration.source_rules[card.group],manifest);
      if(skipped.length)editor.createEl("p",{text:`Not generated for this note (template filter): ${skipped.join(", ")}`,cls:"srs-muted",
        attr:{title:"These templates' `when` filters exclude this note. See config/cards.json."}});
      if(!card.content_error) {
        // Question and answer in separate boxes. Like the browser rows, the answer drops
        // the question it repeats ({{FrontSide}}<hr id=answer>).
        const preview=editor.createDiv({cls:"srs-card-preview"});
        for(const [heading,text,answer] of [["Question",card.frontText,false],["Answer",cardAnswerPart(card.backText,card.frontText),true]]){
          const side=preview.createEl("section",{cls:"srs-preview-side"});
          side.createEl("h5",{text:heading});displayCardContent(side,text,answer);
        }
      }
      const metadata=editor.createEl("details",{cls:"srs-card-metadata"});
      metadata.createEl("summary",{text:"Card details"});
      metadata.createEl("p",{text:`${card.anki_notetype||"Card"} · ${card.template_key||`ordinal ${card.anki_ordinal}`}`});
      metadata.createEl("p",{text:`Card ID: ${card.id}`});
      if(card.source?.path)editor.createEl("a",{text:"Open source"}).onclick=()=>api.workspace.openLinkText(card.source.path,"","tab");
      const cardActions=editor.createDiv();
      // Choosing one card is explicit, so it can be reviewed even if suspended or not due.
      if(reviewable)cardActions.createEl("button",{text:"Review now"}).onclick=()=>{if(leaveEditor())startOnDemand([card.id],title,[card.id]);};
      if(card.source?.path)cardActions.createEl("button",{text:"Browse cards from this note"}).onclick=()=>browseNote(card.source.path);
      noteFieldsSection(editor,card);
      if(card.content_error)editor.createEl("p",{text:card.content_error,cls:"srs-errors"});
      const statsLine=editor.createEl("p"),attention=editor.createDiv({cls:"srs-attention"});
      const refreshStats=()=>{const {report,audit}=stats();
        statsLine.textContent=cardStatsText(report?.cards.get(card.id),states.get(card.id)?.state,Boolean(report));
        attention.empty();const reasons=audit?.get(card.id);if(!reasons)return;
        attention.createEl("h5",{text:"Needs attention"});
        for(const key of reasons){const p=attention.createEl("p");p.createEl("strong",{text:`${AUDIT_REASONS[key].label}: `});p.createSpan({text:`${AUDIT_REASONS[key].description}. ${AUDIT_REASONS[key].advice}`});}};
      refreshStats();
      const history=editor.createEl("details");history.createEl("summary",{text:"Review history"});
      let historyLoaded=false;history.ontoggle=async()=>{if(!history.open||historyLoaded)return;historyLoaded=true;
        try{const events=await index.reviewsFor(card.id);history.createEl("p",{text:`${events.length} attempts (latest 100 shown)`});
        for(const event of events.slice(0,100))history.createEl("p",{text:reviewHistoryLine(event)});
        }catch(e){history.createEl("p",{text:e.message});historyLoaded=false;}};
      const suspension=editor.createEl("label",{text:"Suspended "});
      const suspended=suspension.createEl("input",{type:"checkbox"});
      const originalSuspended=cardSuspended(card,states.get(card.id));suspended.checked=originalSuspended;
      const tagLabel=editor.createEl("label",{text:"Card tags (comma-separated)"});
      const tags=tagLabel.createEl("input",{type:"text",value:(card.card_settings?.tags||[]).join(", ")});
      const profileLabel=editor.createEl("label",{text:"Scheduling profile"});
      const profileSelect=profileLabel.createEl("select",{attr:{"aria-label":"Card scheduling profile"}});
      profileSelect.createEl("option",{value:"",text:`Automatic (${configuration.profiles[studyProfileId({...card,card_settings:{...card.card_settings,profile:null}},configuration,manifest)].name})`});
      for(const [id,p] of Object.entries(configuration.profiles))profileSelect.createEl("option",{value:id,text:p.name||id});
      profileSelect.value=card.card_settings?.profile||"";
      const changed=editor.createDiv({cls:"srs-muted",attr:{role:"status"}});
      suspended.onchange=tags.oninput=()=>{managerDirty=true;changed.textContent="Unsaved changes";};
      profileSelect.onchange=()=>{managerDirty=true;changed.textContent="Unsaved changes";};
      const buttons=editor.createDiv();
      buttons.createEl("button",{text:"Save card settings",cls:"mod-cta"}).onclick=()=>{
        return saveCardSettings(card,cardSettingsChanges(card,{suspended:suspended.checked,originalSuspended,tagsText:tags.value,profile:profileSelect.value}));
      };
      buttons.createEl("button",{text:"Use imported defaults"}).onclick=()=>saveCardSettings(card,{suspended:null,tags:null,profile:null});
      buttons.createEl("button",{text:"Close settings"}).onclick=close;
      return refreshStats;
    }
