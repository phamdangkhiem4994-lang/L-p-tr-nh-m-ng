export const PROFILES = Object.freeze({
  normal: Object.freeze({delay:0,jitter:0,loss:0}),
  mobile: Object.freeze({delay:80,jitter:20,loss:1}),
  weak: Object.freeze({delay:300,jitter:50,loss:10}),
  severe: Object.freeze({delay:800,jitter:200,loss:25})
});

const bounded=(value,max)=>Math.min(max,Math.max(0,Math.round(Number(value)||0)));

export class NetworkSimulator {
  constructor({random=Math.random,clock=()=>performance.now(),log=()=>{}}={}) {
    Object.assign(this,{random,clock,log,profile:'normal',offline:false,config:{...PROFILES.normal}});
    this.stats={delayed:0,dropped:0,cancelled:0};
    this.queues={sent:[],received:[]};
  }
  configure(profile,custom={}) {
    if(profile!=='custom'&&!Object.hasOwn(PROFILES,profile))throw Error('Unknown network profile');
    const config=profile==='custom'?custom:PROFILES[profile];
    this.profile=profile;
    this.config={delay:bounded(config.delay,2000),jitter:bounded(config.jitter,500),loss:bounded(config.loss,100)};
    this.log('Đã áp dụng cấu hình mô phỏng');
  }
  get active(){return this.profile!=='normal'||this.offline;}
  transmit(direction,type,deliver,onDrop=()=>{}) {
    const {delay,jitter,loss}=this.config;
    if(this.offline||loss>0&&this.random()*100<loss) {
      this.stats.dropped++;
      this.log(`Bỏ thông điệp ${direction==='sent'?'↑':'↓'} ${type}`);
      onDrop();
      return;
    }
    const queue=this.queues[direction];
    const lag=Math.max(0,Math.round(delay+(jitter?(this.random()*2-1)*jitter:0)));
    // Keep WebSocket ordering within each direction, even when jitter changes.
    const now=this.clock();
    const due=Math.max(now+lag,queue.at(-1)?.due??now);
    if(due<=now&&!queue.length){deliver();return;}
    this.stats.delayed++;
    const item={due,timer:null};
    queue.push(item);
    item.timer=setTimeout(()=>{
      queue.splice(queue.indexOf(item),1);
      deliver();
    },Math.ceil(due-now));
  }
  cancel() {
    for(const queue of Object.values(this.queues)) {
      for(const item of queue)clearTimeout(item.timer);
      this.stats.cancelled+=queue.length;
      queue.length=0;
    }
  }
}
