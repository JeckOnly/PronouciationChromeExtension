document.getElementById('allow').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    document.getElementById('message').textContent = '授权成功。返回 YouTube 页面，在插件里点击录音。';
  } catch (error) {
    document.getElementById('message').textContent = `无法启用麦克风。请检查浏览器和系统的麦克风权限。${error.message}`;
  }
};
