const chatHistory = document.getElementById('chat-history');
const chatForm = document.getElementById('chat-form');
const userInput = document.getElementById('user-input');
const imageUpload = document.getElementById('image-upload');
const previewArea = document.getElementById('preview-area');
const imagePreview = document.getElementById('image-preview');
const removeImage = document.getElementById('remove-image');
const sendBtn = document.getElementById('send-btn');

let selectedFile = null;

// Handle image selection
imageUpload.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
        // Validate format
        const supportedTypes = ['image/png', 'image/jpeg'];
        if (!supportedTypes.includes(file.type)) {
            alert('Please upload a PNG or JPEG image.');
            imageUpload.value = '';
            return;
        }

        selectedFile = file;
        const reader = new FileReader();
        reader.onload = function (e) {
            imagePreview.src = e.target.result;
            previewArea.classList.remove('hidden');
        };
        reader.readAsDataURL(file);
    }
});

// Remove selected image
removeImage.addEventListener('click', () => {
    selectedFile = null;
    imageUpload.value = '';
    previewArea.classList.add('hidden');
    imagePreview.src = '';
});

// Append message to chat
function appendMessage(role, content, products = [], imageUrl = null, searchMode = null, isLoading = false) {
    const messageDiv = document.createElement('div');
    messageDiv.className = `message ${role}`;
    
    // Image-based search badge
    if (role === 'assistant' && searchMode === 'image') {
        const badge = document.createElement('div');
        badge.className = 'search-badge';
        badge.innerHTML = '🔍 Image-based search';
        messageDiv.appendChild(badge);
    }

    // Image attachment if available
    if (imageUrl) {
        const img = document.createElement('img');
        img.src = imageUrl;
        img.className = 'chat-image';
        messageDiv.appendChild(img);
    }

    // Text content
    const textP = document.createElement('p');
    textP.className = 'chat-text';
    if (isLoading) {
        textP.innerHTML = `${content} <span class="loading-dots"><span></span><span></span><span></span></span>`;
    } else {
        // Convert newlines to <br>
        textP.innerHTML = content.replace(/\n/g, '<br>');
    }
    messageDiv.appendChild(textP);

    // Product cards if available
    if (products.length > 0) {
        const productContainer = document.createElement('div');
        productContainer.className = 'product-cards';
        
        products.forEach(p => {
            const card = document.createElement('div');
            card.className = 'product-card';
            
            card.innerHTML = `
                <img src="/images/${p['Image File']}" alt="${p['Product Name']}" 
                     onerror="this.style.background='linear-gradient(135deg, #e0e7ff, #ede9fe)'; this.style.display='flex'; this.style.alignItems='center'; this.style.justifyContent='center'; this.src=''; this.alt='👟'">
                <div class="product-info">
                    <h3 title="${p['Product Name']}">${p['Product Name']}</h3>
                    <div class="brand">${p['Brand']}</div>
                    <div class="price">$${p['Price (USD)']}</div>
                    <div class="rating">⭐ ${p['Rating']}</div>
                </div>
            `;
            productContainer.appendChild(card);
        });
        
        messageDiv.appendChild(productContainer);
    }

    chatHistory.appendChild(messageDiv);
    chatHistory.scrollTo({
        top: chatHistory.scrollHeight,
        behavior: 'smooth'
    });
}

// Handle form submission
chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const message = userInput.value.trim();
    if (!message && !selectedFile) return;

    // 1. Show user message with image if available
    const userMsgContent = message || (selectedFile ? "" : "");
    const userImageUrl = selectedFile ? imagePreview.src : null;
    appendMessage('user', userMsgContent, [], userImageUrl);

    // 2. Prepare request
    const formData = new FormData();
    if (message) formData.append('message', message);
    if (selectedFile) formData.append('image', selectedFile);

    // Show loading message
    appendMessage('assistant', "Thinking", [], null, null, true);
    const loadingDiv = chatHistory.lastElementChild;

    // Reset input text and preview area
    userInput.value = '';
    selectedFile = null;
    imageUpload.value = '';
    previewArea.classList.add('hidden');
    imagePreview.src = '';
    sendBtn.disabled = true;

    try {
        const response = await fetch('/chat', {
            method: 'POST',
            body: formData
        });

        const data = await response.json();
        
        if (!response.ok) {
            throw new Error(data.error || 'Network response was not ok');
        }
        
        // Remove loading message
        loadingDiv.remove();

        // 3. Show assistant response
        appendMessage('assistant', data.recommendation, data.products, null, data.searchMode);

    } catch (error) {
        console.error('Error:', error);
        if (loadingDiv) loadingDiv.remove();
        appendMessage('assistant', `I'm sorry, I encountered an error: ${error.message}`);
    } finally {
        sendBtn.disabled = false;
    }
});
