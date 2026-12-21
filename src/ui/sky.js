// Seeded ridgelines keep the same landscape across live dashboard updates.
export function landscape(canvas) {
  const ctx = canvas.getContext('2d')
  const width = 2400, height = 620
  canvas.width = width
  canvas.height = height
  let seed = 823
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  function fill(gradient, colors) {
    for (const [position, value] of colors) gradient.addColorStop(position, value)
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, width, height)
  }
  fill(ctx.createLinearGradient(0,0,0,height), [[0,'#171934'],[.38,'#59548c'],[.63,'#b080a2'],[.8,'#fabea2'],[1,'#393859']])
  const x = 1760, y = 231, r = 139
  fill(ctx.createRadialGradient(x,y,0,x,y,790), [[0,'#ffcdaa'],[.26,'#ffad9399'],[.75,'#ac73b72a'],[1,'#ab65bc00']])
  for (let i=0; i<850; i++) {
    const sx = random()*width, sy = random()*400
    const size = random() ** 7 * 2.3 + .5
    ctx.fillStyle = 'rgba(255,246,227,' + random()*(1-sy/420) + ')'
    ctx.beginPath()
    ctx.arc(sx,sy,size,0,Math.PI*2)
    ctx.fill()
    if (size>2.6 && sy<180) {
      ctx.fillRect(sx-.6,sy-6,1.2,12)
      ctx.fillRect(sx-6,sy-.6,12,1.2)
    }
  }
  ctx.save()
  ctx.shadowColor = '#ffe1bb80'
  ctx.shadowBlur = 46
  const moon = ctx.createLinearGradient(x,y-r,x,y+r)
  moon.addColorStop(0,'#fff4db')
  moon.addColorStop(1,'#ffc498')
  ctx.fillStyle = moon
  ctx.beginPath()
  ctx.arc(x,y,r,0,Math.PI*2)
  ctx.fill()
  ctx.restore()
  // Fine striations across the twilight sky.
  for (let i=0;i<460;i++) {
    const a = random()*width, b = 180+random()*280
    ctx.fillStyle = random()>.5?'#ffd2bd12':'#7354760c'
    ctx.beginPath()
    ctx.ellipse(a,b,random()*155,random()*2.6, -.035,0,Math.PI*2)
    ctx.fill()
  }
  function ridge(points, color, roughness, trees) {
    const line = []
    function section(a,b,c,d) {
      if(c-a<=1) {line[a]=b;return}
      const mid = Math.floor((c+a)/2)
      const peak = (b+d)/2 + (random()-.5)*Math.pow(c-a,.77)*roughness
      section(a,b,mid,peak)
      section(mid,peak,c,d)
    }
    points.forEach(([a,b],i) => {if(i) section(...points[i-1],a,b)})
    ctx.fillStyle=color
    ctx.beginPath()
    ctx.moveTo(0,height)
    line.forEach((v,i)=>ctx.lineTo(i,v))
    ctx.lineTo(width,height)
    ctx.fill()
    if(!trees) return
    for(let i=0;i<width;i+=2) {
      const h = (random()**3+.12)*trees*(.5+Math.abs(i-x)/800)
      const base=line[i]+4
      ctx.beginPath()
      ctx.moveTo(i,base-h)
      for(let j=1;j<12;j++) ctx.lineTo(i+h*.15*j/12*random(),base-h+h*j/11)
      for(let j=11;j>0;j--) ctx.lineTo(i-h*.15*j/12*random(),base-h+h*j/11)
      ctx.fill()
    }
  }
  ridge([[0,280],[880,310],[1190,265],[1360,320],[1480,293],[1580,333],[1710,306],[1820,335],[1930,290],[2030,305],[2160,229],[2400,312]],'#936c8a',.62,0)
  ridge([[0,320],[820,330],[1100,212],[1260,277],[1330,258],[1490,348],[1620,380],[1820,349],[2110,274],[2190,314],[2400,175]],'#65567c',.78,0)
  ridge([[0,400],[920,256],[1100,344],[1210,320],[1480,398],[1660,409],[1860,375],[1980,325],[2090,350],[2300,233],[2400,210]],'#454061',.6,9)
  ridge([[0,200],[780,280],[1100,410],[1320,379],[1530,442],[1800,467],[2110,362],[2400,300]],'#292b47',.64,21)
  ridge([[0,320],[860,431],[1100,387],[1260,460],[1440,471],[1730,550],[1990,483],[2220,405],[2400,358]],'#171b30',.55,50)
  ridge([[0,396],[850,498],[1150,464],[1340,538],[1510,523],[1790,589],[2170,500],[2400,437]],'#0d1120',.5,105)
  const pixels=ctx.getImageData(0,0,width,height)
  for(let i=0;i<pixels.data.length;i+=4) {
    const grain=(random()-.5)*21
    for(let c=0;c<3;c++) pixels.data[i+c]+=grain
  }
  ctx.putImageData(pixels,0,0)
  fill(ctx.createLinearGradient(0,0,width,0), [[0,'#14152bef'],[.26,'#17172cd1'],[.52,'#19182733'],[.72,'#19182700']])
}
