// One transfer, as the day bill, the combined settlement and the transfer
// detail all show it. The card only reports what was tapped; the page that
// holds it decides what to do, so settling keeps one implementation.
Component({
  properties:{
    // A row from services/multi-bill.js transferRow.
    card:{type:Object,value:null},
    busy:Boolean,
    // The kind of the action in progress on this card, for its spinner.
    acting:String,
    // false hides 「详情 ›」: the detail page shows the same card.
    link:{type:Boolean,value:true},
    // false hides the buttons: the detail page puts them at the bottom.
    buttons:{type:Boolean,value:true},
  },
  methods:{
    act(e){if(!this.data.busy)this.triggerEvent('action',{kind:e.currentTarget.dataset.kind})},
    revoke(){this.triggerEvent('revoke',{paymentId:this.data.card.paymentId})},
    revokeMark(){this.triggerEvent('revokemark',{markId:this.data.card.markId})},
    open(){this.triggerEvent('detail',{})},
  },
})
