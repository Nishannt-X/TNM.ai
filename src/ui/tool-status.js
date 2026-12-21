// Status comes from external commands and APIs. Render it as text.
export function renderToolStatus(panel, { tirion, omega, key, gate }) {
  panel.querySelector('#tirion-version').textContent=tirion??'CLI unavailable'
  panel.querySelector('#omega-version').textContent=omega
  panel.querySelector('#sonar-status').textContent=key?'Main gate · '+(gate??'No public result yet'):'Import the GitHub repository to connect your project.'
  const projectLink=panel.querySelector('#sonar-project')
  const projectURL=new URL(key?'/dashboard':'/','https://sonarcloud.io')
  if(key)projectURL.searchParams.set('id',key)
  projectLink.href=projectURL.href
  projectLink.textContent=key?'Open project':'Set up SonarQube'
}
