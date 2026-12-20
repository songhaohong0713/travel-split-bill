const api=require('../../services/api')
const ui=require('../../services/ledger-view')
Page({
  data:{name:'',myTripName:'',currency:'CNY',currencies:['CNY','JPY','USD','KRW'],startDate:'',endDate:'',currencyOpen:false,creating:false,error:'',cadence:'daily'},
  onLoad(){try{const stored=wx.getStorageSync && wx.getStorageSync('profileNickname');if(stored)this.setData({myTripName:stored})}catch(_){}},
  onName(e){this.setData({name:e.detail.value,validName:!!e.detail.value.trim()&&!!String(this.data.myTripName||'').trim()})},
  onMyTripName(e){this.setData({myTripName:e.detail.value,validName:!!String(this.data.name||'').trim()&&!!e.detail.value.trim()})},
  onDates(e){this.setData({startDate:e.detail.start,endDate:e.detail.end})},
  openCurrency(){this.setData({currencyOpen:true})},
  closeCurrency(){this.setData({currencyOpen:false})},
  chooseCurrency(e){this.setData({currency:e.currentTarget.dataset.currency,currencyOpen:false})},
  // Daily by default: when a trip is created only its creator is on it.
  chooseCadence(e){this.setData({cadence:e.currentTarget.dataset.cadence,error:''})},
  stop(){},
  createTrip(){return ui.createTrip.call(this)},
})
